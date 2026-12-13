import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { ensureEfiPixSchema, ensureOperationalNotificationSchema, ensureWhatsAppCollectionSchema, getDb, withClientBillingLock, withEfiPixJobLock, type Database } from '@/db';
import { efiPixCharges as charges, efiPixPayments as payments, efiPixWebhookEvents as hooks, organizations } from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import { saoPauloDateKey } from '@/lib/business-date';
import { EfiPixError, efiBank, efiPixConfig, type EfiBank, type EfiPixConfig } from '@/lib/efi-pix-bank';
import { getPixAccount, recordEfiPayment, type EfiCharge } from '@/lib/efi-pix-ledger';
import { efiChargeExpiration, efiCopyCode, efiEndToEndId, efiMoneyCents, efiObject, efiQrImage, efiTxid, parseEfiPayment } from '@/lib/efi-pix-rules';
import { ledgerCents, maxFinanceCents } from '@/lib/enterprise-finance';
import { chargeAllowed, cycleCharge, legacySubscription } from '@/lib/subscription-billing';
import { loadClientBilling, requireSubscriptionSchema, selectClient } from '@/lib/subscription-service';

const minute = 60_000;
const day = 1440 * minute;
const stopPolling = '9999-12-31T00:00:00.000Z';
const liveStates = ['creating', 'active', 'canceling'];
const addTime = (ms: number) => new Date(Date.now() + ms).toISOString();
export const pixChargeScope = (config: EfiPixConfig) => and(eq(charges.organizationId, config.organizationId), eq(charges.environment, config.environment));
const paymentScope = (config: EfiPixConfig) => and(eq(payments.organizationId, config.organizationId), eq(payments.environment, config.environment));

export async function requirePixSchema() {
  if (!await ensureEfiPixSchema()) throw new EfiPixError('As tabelas Pix estão temporariamente indisponíveis.', 503, 'database');
}

async function requirePixSettlement() {
  await requireSubscriptionSchema();
  await requirePixSchema();
  if (!await ensureOperationalNotificationSchema() || !await ensureWhatsAppCollectionSchema()) {
    throw new EfiPixError('O registro financeiro ou a fila de avisos está indisponível.', 503, 'database');
  }
}

export async function findPixCharge(db: Database, config: EfiPixConfig, value: number | string) {
  const [row] = await db.select().from(charges).where(and(pixChargeScope(config),
    typeof value === 'number' ? eq(charges.id, value) : eq(charges.txid, value))).limit(1);
  if (!row) throw new EfiPixError('Cobrança Pix não encontrada.', 404);
  if (row.keyDigest !== config.keyDigest) throw new EfiPixError('A cobrança pertence a outra chave Pix. Consulte a configuração da integração.', 409);
  return row;
}

async function updateCharge(db: Database, charge: EfiCharge, values: Partial<typeof charges.$inferInsert>) {
  await db.update(charges).set({ ...values, updatedAt: addTime(0) }).where(and(eq(charges.id, charge.id),
    eq(charges.organizationId, charge.organizationId), eq(charges.environment, charge.environment)));
}

export async function currentPixCycle(db: Pick<Database, 'select'>, organizationId: number, clientId: number, locked = false) {
  const client = await selectClient(db, organizationId, clientId, locked);
  if (!client) return null;
  const today = saoPauloDateKey();
  const { settings, periods } = await loadClientBilling(db, organizationId, clientId);
  const subscription = settings ?? legacySubscription(client.dueDate);
  const cents = ledgerCents(cycleCharge(client.amount, subscription));
  return { client, revision: subscription.revision, cents, payable: chargeAllowed(client, periods, today) && cents > 0 && cents <= maxFinanceCents };
}

const bankPath = (charge: EfiCharge) => '/v2/cob/' + charge.txid;
const bankMissing = (error: unknown) => error instanceof EfiPixError && error.status === 404;

async function reserveCharge(config: EfiPixConfig, user: SessionUser, clientId: number, expectedDueDate: string) {
  return withClientBillingLock(config.organizationId, clientId, db => db.transaction(async tx => {
    const cycle = await currentPixCycle(tx, config.organizationId, clientId, true);
    if (!cycle || !cycle.payable || cycle.client.dueDate !== expectedDueDate) {
      throw new EfiPixError('O vencimento mudou ou a mensalidade não está aberta. Atualize a Central de Cobranças.', 409);
    }
    if (!await getPixAccount(tx, config.organizationId, config.accountId)) {
      throw new EfiPixError('Selecione no servidor uma conta bancária da empresa para os créditos da Efí.', 409);
    }
    const [open] = await tx.select().from(charges).where(and(pixChargeScope(config),
      eq(charges.clientId, clientId), eq(charges.openDueDate, expectedDueDate))).limit(1);
    if (open) return open;
    const [prior] = await tx.select({ id: payments.id }).from(payments).innerJoin(charges, and(
      eq(charges.id, payments.chargeId), pixChargeScope(config),
    )).where(and(paymentScope(config), eq(charges.clientId, clientId), eq(charges.dueDate, expectedDueDate))).limit(1);
    if (prior) throw new EfiPixError('Já houve recebimento Pix para esse ciclo. Confira o histórico antes de emitir outra cobrança.', 409);
    const now = new Date();
    const iso = now.toISOString();
    const expiresAt = efiChargeExpiration(expectedDueDate, now);
    if (Date.parse(expiresAt) - now.getTime() > 365 * day) throw new EfiPixError('O ciclo está muito distante para emitir este QR Code.');
    const [created] = await tx.insert(charges).values({
      organizationId: config.organizationId, environment: config.environment, clientId, clientName: cycle.client.name,
      accountId: config.accountId, dueDate: expectedDueDate, billingRevision: cycle.revision, expectedCents: cycle.cents,
      openDueDate: expectedDueDate, txid: randomBytes(16).toString('hex'), keyDigest: config.keyDigest,
      expiresAt, state: 'creating', createdAt: iso, updatedAt: iso, nextCheckAt: iso,
    }).$returningId();
    const [reserved] = await tx.select().from(charges).where(eq(charges.id, created.id)).limit(1);
    await writeAudit(user, 'efi_pix_create', 'client', clientId, 'Cobrança Pix preparada para emissão na Efí.', tx);
    return reserved;
  }));
}

function validateBankCharge(config: EfiPixConfig, charge: EfiCharge, data: Record<string, unknown>) {
  if (data.txid !== charge.txid || data.chave !== config.merchantKey
    || efiMoneyCents(efiObject(data.valor).original) !== charge.expectedCents) {
    throw new EfiPixError('A cobrança na Efí diverge do TXID, chave ou valor que foi emitido.', 409, 'verification');
  }
  return data;
}

async function verifyBankPayment(config: EfiPixConfig, bank: EfiBank, charge: EfiCharge, e2e: string, webhookFee?: number | null) {
  const payment = parseEfiPayment(await bank.call('GET', '/v2/pix/' + e2e));
  if (!payment || payment.e2eId !== e2e || payment.txid !== charge.txid
    || payment.key && payment.key !== config.merchantKey) {
    throw new EfiPixError('O Pix consultado não corresponde a esta cobrança.', 409, 'verification');
  }
  const fee = webhookFee != null && webhookFee <= payment.grossCents ? webhookFee : null;
  return { ...payment, feeCents: payment.feeCents ?? fee };
}

async function processBankPayments(config: EfiPixConfig, bank: EfiBank, charge: EfiCharge, raw: unknown) {
  const ids = Array.isArray(raw) ? [...new Set(raw.map(item => efiObject(item).endToEndId).filter(efiEndToEndId))] : [];
  for (const id of ids) {
    const [hint] = await getDb().select({ fee: hooks.feeCents }).from(hooks)
      .where(and(eq(hooks.e2eId, id), eq(hooks.organizationId, config.organizationId), eq(hooks.environment, config.environment))).limit(1);
    await recordEfiPayment(charge, await verifyBankPayment(config, bank, charge, id, hint?.fee));
  }
  return ids.length;
}

async function syncCharge(db: Database, config: EfiPixConfig, bank: EfiBank, charge: EfiCharge): Promise<void> {
  if (charge.keyDigest !== config.keyDigest) {
    await updateCharge(db, charge, { nextCheckAt: addTime(day), result: 'A chave Pix configurada mudou. Confira o vínculo com a Efí.' });
    return;
  }
  let remote: Record<string, unknown> | null;
  try { remote = validateBankCharge(config, charge, await bank.call('GET', bankPath(charge))); }
  catch (error) {
    if (!bankMissing(error)) throw error;
    remote = null;
  }
  const cycle = liveStates.includes(charge.state) ? await currentPixCycle(db, charge.organizationId, charge.clientId) : null;
  const outdated = !cycle?.payable || cycle.client.dueDate !== charge.dueDate
    || cycle.cents !== charge.expectedCents || cycle.revision !== charge.billingRevision;
  const calendar = efiObject(remote?.calendario);
  const bankStart = typeof calendar.criacao === 'string' ? Date.parse(calendar.criacao) : NaN;
  const seconds = Number(calendar.expiracao);
  const expiry = Number.isFinite(bankStart) && Number.isInteger(seconds) && seconds > 0 && seconds <= 366 * 86_400
    ? new Date(bankStart + seconds * 1000).toISOString() : charge.expiresAt;
  const isExpired = expiry <= addTime(0);
  if (!remote) {
    if (charge.state === 'creating' && !outdated && !isExpired) {
      const seconds = Math.ceil((Date.parse(charge.expiresAt) - Date.now()) / 1000);
      remote = validateBankCharge(config, charge, await bank.call('PUT', bankPath(charge), {
        calendario: { expiracao: seconds }, valor: { original: (charge.expectedCents / 100).toFixed(2) },
        chave: config.merchantKey, solicitacaoPagador: 'Mensalidade com vencimento em ' + charge.dueDate.split('-').reverse().join('/'),
      }));
    } else {
      const unsent = charge.locationId === null && ['creating', 'canceling'].includes(charge.state);
      if (!unsent) throw new EfiPixError('A Efí ainda não disponibilizou a cobrança emitida.', 503, 'bank');
      await updateCharge(db, charge, { state: charge.state === 'canceling' || outdated ? 'canceled' : 'expired',
        openDueDate: null, lastCheckedAt: addTime(0), nextCheckAt: stopPolling });
      return;
    }
  }
  if (await processBankPayments(config, bank, charge, remote.pix)) {
    await updateCharge(db, charge, { lastCheckedAt: addTime(0), nextCheckAt: stopPolling });
    return;
  }
  if (remote.status === 'CONCLUIDA') {
    const query = new URLSearchParams({ inicio: new Date(Math.max(Date.parse(charge.createdAt) - minute, Date.now() - 7 * day)).toISOString(),
      fim: addTime(0), txid: charge.txid, 'paginacao.itensPorPagina': '100' });
    const recent = await bank.call('GET', '/v2/pix?' + query.toString());
    const matches = Array.isArray(recent.pix) ? recent.pix.filter(row => efiObject(row).txid === charge.txid) : [];
    if (await processBankPayments(config, bank, charge, matches)) {
      await updateCharge(db, charge, { lastCheckedAt: addTime(0), nextCheckAt: stopPolling });
      return;
    }
    await updateCharge(db, charge, { state: 'review', result: 'A Efí concluiu a cobrança. Aguardando identificação do Pix recebido.',
      lastCheckedAt: addTime(0), nextCheckAt: addTime(minute) });
    return;
  }
  if (remote.status === 'ATIVA' && (charge.state === 'canceling' || outdated && liveStates.includes(charge.state)) && !isExpired) {
    // Keep the local claim until the provider confirms the removal. A concurrent payment can still win at the bank.
    await updateCharge(db, charge, { state: 'canceling', nextCheckAt: addTime(minute) });
    remote = validateBankCharge(config, charge, await bank.call('PATCH', bankPath(charge), { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' }));
    if (await processBankPayments(config, bank, charge, remote.pix)) {
      await updateCharge(db, charge, { lastCheckedAt: addTime(0), nextCheckAt: stopPolling });
      return;
    }
  }
  if (remote.status === 'REMOVIDA_PELO_USUARIO_RECEBEDOR' || remote.status === 'REMOVIDA_PELO_PSP' || isExpired && remote.status === 'ATIVA') {
    await updateCharge(db, charge, { state: isExpired && remote.status === 'ATIVA' ? 'expired' : 'canceled', openDueDate: null,
      expiresAt: expiry, lastCheckedAt: addTime(0), nextCheckAt: Date.parse(expiry) + 7 * day < Date.now() ? stopPolling : addTime(6 * 60 * minute),
      result: '' });
    return;
  }
  if (remote.status !== 'ATIVA' || charge.state === 'canceling') {
    throw new EfiPixError('A Efí ainda não confirmou o estado da cobrança. Consulte novamente.', 503, 'bank');
  }
  const location = Number(efiObject(remote.loc).id ?? charge.locationId);
  if (!Number.isSafeInteger(location) || location < 1 || location > 2_147_483_647) {
    throw new EfiPixError('A Efí ainda não retornou a localização do QR Code.', 503, 'bank');
  }
  const qr = charge.qrImage && charge.pixCode && charge.locationId === location ? null
    : await bank.call('GET', '/v2/loc/' + location + '/qrcode');
  const qrImage = qr ? efiQrImage(qr.imagemQrcode) : charge.qrImage;
  const code = qr ? efiCopyCode(qr.qrcode) ?? efiCopyCode(remote.pixCopiaECola) : charge.pixCode;
  if (!qrImage || !code) throw new EfiPixError('O Pix Copia e Cola ou a imagem do QR Code está indisponível.', 503, 'bank');
  await updateCharge(db, charge, { locationId: location, state: 'active', qrImage, pixCode: code,
    expiresAt: expiry, lastCheckedAt: addTime(0), nextCheckAt: addTime(2 * minute), result: '' });
}

async function pollCharge(db: Database, config: EfiPixConfig, bank: EfiBank, charge: EfiCharge) {
  try { await syncCharge(db, config, bank, charge); }
  catch (error) {
    const message = error instanceof EfiPixError ? error.message : 'Falha temporária na consulta à Efí.';
    await updateCharge(db, charge, { result: message, nextCheckAt: addTime(error instanceof EfiPixError && error.status === 429 ? 5 * minute : 2 * minute) });
    throw error;
  }
  return findPixCharge(db, config, charge.id);
}

export async function runPixOperation<T>(config: EfiPixConfig, operation: (db: Database, bank: EfiBank) => Promise<T>) {
  await requirePixSettlement();
  const result = await withEfiPixJobLock(async db => {
    await assertActiveCompany(db, config.organizationId);
    return { value: await operation(db, await efiBank(config)) };
  });
  if (!result) throw new EfiPixError('A integração já está consultando a Efí. Tente novamente em instantes.', 409);
  return result.value;
}

export function createEfiCharge(config: EfiPixConfig, user: SessionUser, clientId: number, dueDate: string) {
  return runPixOperation(config, async (db, bank) => {
    let charge = await reserveCharge(config, user, clientId, dueDate);
    if (!liveStates.includes(charge.state)) return charge;
    if (charge.state === 'active' && charge.expiresAt > addTime(0) && charge.qrImage) {
      const cycle = await currentPixCycle(db, charge.organizationId, charge.clientId);
      if (cycle?.revision === charge.billingRevision && cycle.cents === charge.expectedCents) return charge;
    }
    charge = await pollCharge(db, config, bank, charge);
    if (charge.state === 'expired') return pollCharge(db, config, bank, await reserveCharge(config, user, clientId, dueDate));
    return charge;
  });
}

export function updateEfiCharge(config: EfiPixConfig, user: SessionUser, id: number, cancel = false) {
  return runPixOperation(config, async (db, bank) => {
    const charge = await findPixCharge(db, config, id);
    if (cancel && !liveStates.includes(charge.state)) throw new EfiPixError('Somente cobranças pendentes podem ser canceladas.', 409);
    if (!cancel) return pollCharge(db, config, bank, charge);
    await updateCharge(db, charge, { state: 'canceling', nextCheckAt: addTime(0) });
    if (charge.state !== 'canceling') await writeAudit(user, 'efi_pix_cancel', 'client', charge.clientId, 'Cancelamento da cobrança Pix solicitado.');
    return pollCharge(db, config, bank, { ...charge, state: 'canceling' });
  });
}

export function reconcileEfiReceipt(config: EfiPixConfig, user: SessionUser, chargeId: number, endToEndId: string,
  decision?: { receiptId: number } | { bookWithoutRenewal: true }) {
  return runPixOperation(config, async (db, bank) => {
    const charge = await findPixCharge(db, config, chargeId);
    const verified = await verifyBankPayment(config, bank, charge, endToEndId);
    return recordEfiPayment(charge, verified, decision ? { ...decision, actorId: user.id } : undefined);
  });
}

async function assertActiveCompany(db: Database, organizationId: number) {
  const [org] = await db.select({ id: organizations.id }).from(organizations)
    .where(and(eq(organizations.id, organizationId), eq(organizations.status, 'active'))).limit(1);
  if (!org) throw new EfiPixError('A empresa da integração Pix está indisponível.', 503, 'configuration');
}

export async function testEfiConnection(config: EfiPixConfig) {
  const bank = await efiBank(config);
  const grants = await bank.scopes();
  if (!await getPixAccount(getDb(), config.organizationId, config.accountId)) {
    throw new EfiPixError('Cadastre a conta Efí no Financeiro e confira o identificador da conta no servidor.', 409, 'account');
  }
  if (grants.missing.length === 0) {
    const query = new URLSearchParams({ inicio: addTime(-minute), fim: addTime(0), 'paginacao.itensPorPagina': '1' });
    await bank.call('GET', '/v2/pix?' + query.toString());
  }
  const webhook = config.webhookUrl && grants.webhook ? await efiWebhookStatus(config, bank) : 'polling';
  return { ...grants, online: true, checkedAt: addTime(0), webhookStatus: webhook };
}

async function efiWebhookStatus(config: EfiPixConfig, bank: EfiBank) {
  try {
    const active = await bank.call('GET', '/v2/webhook/' + config.merchantKey);
    return active.webhookUrl === config.webhookUrl ? 'registered' : 'different';
  } catch (error) {
    if (bankMissing(error)) return 'available';
    throw error;
  }
}

export function registerEfiWebhook(config: EfiPixConfig) {
  if (!config.webhookUrl) throw new EfiPixError('Disponibilize o relay que valida o certificado da Efí antes de cadastrar o webhook.');
  return runPixOperation(config, async (_db, bank) => {
    const current = await efiWebhookStatus(config, bank);
    if (current === 'different') throw new EfiPixError('Esta chave já possui um webhook diferente cadastrado na Efí.', 409);
    if (current === 'available') await bank.call('PUT', '/v2/webhook/' + config.merchantKey, { webhookUrl: config.webhookUrl });
    return { registered: await efiWebhookStatus(config, bank) === 'registered' };
  });
}
export async function acceptEfiWebhook(config: EfiPixConfig, body: unknown) {
  const events = efiObject(body).pix;
  if (!Array.isArray(events) || events.length > 100) throw new EfiPixError('Evento Pix inválido.');
  await requirePixSchema();
  const candidates = events.map(efiObject).filter(row => efiTxid(row.txid) && efiEndToEndId(row.endToEndId)
    && (row.chave === undefined || row.chave === config.merchantKey));
  if (!candidates.length) return 0;
  const db = getDb();
  const known = await db.select({ txid: charges.txid }).from(charges).where(and(pixChargeScope(config),
    eq(charges.keyDigest, config.keyDigest), inArray(charges.txid, [...new Set(candidates.map(row => String(row.txid)))])));
  const usable = new Set(known.map(row => row.txid));
  const now = addTime(0);
  const rows = candidates.filter(row => usable.has(String(row.txid))).map(row => ({
    organizationId: config.organizationId, environment: config.environment, txid: String(row.txid), e2eId: String(row.endToEndId),
    feeCents: efiMoneyCents(efiObject(row.gnExtras).tarifa), receivedAt: now, nextAttemptAt: now,
  }));
  if (rows.length) await db.insert(hooks).values(rows).onDuplicateKeyUpdate({ set: {
    feeCents: sql`COALESCE(${hooks.feeCents}, VALUES(fee_cents))`, done: false, nextAttemptAt: now,
  } });
  return rows.length;
}

export async function runEfiPixJob() {
  const config = efiPixConfig();
  if (!config) return { skipped: 'disabled' };
  await requirePixSettlement();
  const result = await withEfiPixJobLock(async db => {
    await assertActiveCompany(db, config.organizationId);
    const totals = { checked: 0, reconciled: 0, failures: 0 };
    const deadline = Date.now() + 25_000;
    const bank = await efiBank(config);
    const queued = await db.select().from(hooks).where(and(eq(hooks.organizationId, config.organizationId),
      eq(hooks.environment, config.environment), eq(hooks.done, false), lte(hooks.nextAttemptAt, addTime(0))))
      .orderBy(asc(hooks.nextAttemptAt), asc(hooks.id)).limit(4);
    for (const item of queued) {
      if (Date.now() >= deadline) break;
      try {
        const charge = await findPixCharge(db, config, item.txid);
        await recordEfiPayment(charge, await verifyBankPayment(config, bank, charge, item.e2eId, item.feeCents));
        await db.update(hooks).set({ done: true }).where(eq(hooks.id, item.id));
        totals.reconciled += 1;
      } catch {
        await db.update(hooks).set({ attempts: item.attempts + 1, nextAttemptAt: addTime(Math.min(360, 2 ** Math.min(item.attempts + 1, 9)) * minute) })
          .where(eq(hooks.id, item.id));
        totals.failures += 1;
      }
    }
    const candidates = await db.select().from(charges).where(and(pixChargeScope(config), lte(charges.nextCheckAt, addTime(0))))
      .orderBy(asc(charges.nextCheckAt), asc(charges.id)).limit(8);
    for (const charge of candidates) {
      if (Date.now() >= deadline) break;
      try { await pollCharge(db, config, bank, charge); totals.checked += 1; }
      catch (error) {
        totals.failures += 1;
        if (error instanceof EfiPixError && (error.status === 429 || error.stage === 'oauth' || error.stage === 'transport')) break;
      }
    }
    return totals;
  });
  return result ?? { skipped: 'running' };
}
