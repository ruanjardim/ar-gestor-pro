import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, like, ne, notInArray } from 'drizzle-orm';
import {
  CustomerDuplicateLockTimeoutError,
  clientWhatsappSelection,
  ensureClientDevicesSchema,
  ensureClientPhonesSchema,
  ensureCustomerDuplicateSchema,
  ensureFinancialPlanningSchema,
  ensureSubscriptionBillingSchema,
  ensureWhatsAppCollectionSchema,
  getDb,
  loadClientRegistryCodes,
  migrateLegacyClientDevices,
  migrateLegacyClientPhones,
  prepareClientRegistryForCreate,
  withCustomerDuplicateLock,
  withClientBillingLock,
} from '@/db';
import { reserveClientRegistryCode, saveClientRegistryCode } from '@/scripts/client-registry-schema.mjs';
import { categories, clientDevices, clientPhones, clients, clientSubscriptions, financeAccounts, financialTransactions, notes, settings, subscriptionEvents } from '@/db/schema';
import { authErrorResponse, ensureSameOrigin, requireUser, writeAudit, type SessionUser } from '@/lib/auth';
import { addDaysToDateKey, isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { clientDueNoticeKey, isClientDueNoticeChoice } from '@/lib/client-due-list';
import { parseClientDevices, type ParsedClientDevice } from '@/lib/client-device';
import { parseAppLicenseDraft, type AppLicense } from '@/lib/app-license';
import { applyAppLicense, ensureAppLicenseBilling, readCurrentAppLicenses } from '@/lib/app-license-service';
import { FinanceError, lockFinanceOrganization } from '@/lib/finance-actions';
import { dispatchOperationalNotifications } from '@/lib/operational-push-after';
import { queueOperationalPayment } from '@/lib/operational-payment-outbox';
import type { FinanceTx } from '@/lib/finance-ledger';
import { parseClientPhones } from '@/lib/client-phone';
import { isBillingReliefActive, overdueDays, PAYMENT_GRACE_DAYS, type ClientBlockStatus } from '@/lib/client-status';
import {
  validateCustomerDuplicateResolution,
  type CustomerDuplicateResolution,
} from '@/lib/customer-duplicate-detection';
import { CustomerDuplicateDetectionService } from '@/lib/customer-duplicate-detection-service';
import { formatBrazilianPhone } from '@/lib/phone';
import { normalizeCollectionPhone } from '@/lib/whatsapp-collection-rules';
import { initialCollectionConsent, revokeChangedCollectionPhone } from '@/lib/whatsapp-collection-state';
import { chargeAllowed, coverageSummary, currentCoverage, cycleCharge, legacySubscription } from '@/lib/subscription-billing';
import {
  canManageSubscriptions, commitSubscription, loadClientBilling, loadOrganizationBilling, previewSubscription, recordClientRegistration,
  requireSubscriptionPermission, requireSubscriptionSchema, selectClient, subscriptionClientScope, subscriptionErrorResponse, subscriptionRequestHash,
  validSubscriptionId,
} from '@/lib/subscription-service';
import { planClientRegistration, SubscriptionError } from '@/lib/subscription-planning';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => Response.json(data, { status });

function textValue(value: unknown) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function parseOptionalWhatsapp(value: unknown) {
  const whatsapp = typeof value === 'string' ? value.trim() : '';
  if (!whatsapp) return '';
  const phone = normalizeCollectionPhone(whatsapp);
  if (!phone) throw new Error('Revise o WhatsApp. Informe DDD e número ou use + seguido do código do país.');
  return phone.startsWith('55') ? formatBrazilianPhone(phone) : '+' + phone;
}

function duplicateResolutionFrom(value: unknown): CustomerDuplicateResolution | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const resolution = value as Record<string, unknown>;
  return {
    confirmedDistinct: resolution.confirmedDistinct === true,
    justification: typeof resolution.justification === 'string' ? resolution.justification.slice(0, 500) : '',
    fingerprint: typeof resolution.fingerprint === 'string' ? resolution.fingerprint : '',
    conflictIds: Array.isArray(resolution.conflictIds)
      ? resolution.conflictIds.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
      : [],
  };
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const db = getDb();
    const whatsapp = await clientWhatsappSelection();
    const devicesReady = await ensureClientDevicesSchema();
    const phonesReady = await ensureClientPhonesSchema();
    if (devicesReady) await migrateLegacyClientDevices();
    if (phonesReady) await migrateLegacyClientPhones();
    const today = saoPauloDateKey();
    const billing = await (async () => {
      if (!await ensureSubscriptionBillingSchema()) return null;
      try {
        return await loadOrganizationBilling(user.organizationId, today);
      } catch {
        console.error('[data] Clientes carregados sem as informações de assinatura.');
        return null;
      }
    })();
    const [clientRows, categoryRows, noteRows, settingRows] = await Promise.all([
      db.select({
        id: clients.id, name: clients.name, phone: clients.phone, whatsapp,
        telegramChatId: clients.telegramChatId, categoryId: clients.categoryId,
        categoryName: categories.name, observation: clients.observation,
        dueDate: clients.dueDate, amount: clients.amount, blockStatus: clients.blockStatus,
        blockedAt: clients.blockedAt, lastPaidAt: clients.lastPaidAt,
        billingStatus: clients.billingStatus, billingReason: clients.billingReason,
        billingStartedAt: clients.billingStartedAt, billingEndsAt: clients.billingEndsAt,
      }).from(clients).leftJoin(categories, and(eq(clients.categoryId, categories.id), eq(categories.organizationId, user.organizationId))).where(eq(clients.organizationId, user.organizationId)).orderBy(asc(clients.name)),
      db.select().from(categories).where(eq(categories.organizationId, user.organizationId)).orderBy(asc(categories.name)),
      db.select().from(notes).where(eq(notes.organizationId, user.organizationId)).orderBy(asc(notes.id)),
      db.select().from(settings).where(like(settings.key, `${user.organizationId}:%`)),
    ]);
    let deviceRows: Array<{ id:number; clientId:number; tv:string; app:string; macAddress:string|null; device:string; location:string; sortOrder:number }> = [];
    let phoneRows: Array<{ id:number; clientId:number; label:string; phone:string; sortOrder:number }> = [];
    if (devicesReady) {
      try {
        deviceRows = await db.select({
          id: clientDevices.id, clientId: clientDevices.clientId, tv: clientDevices.tv,
          app: clientDevices.app, macAddress: clientDevices.macAddress, device: clientDevices.device,
          location: clientDevices.location,
          sortOrder: clientDevices.sortOrder,
        }).from(clientDevices).where(eq(clientDevices.organizationId, user.organizationId))
          .orderBy(asc(clientDevices.clientId), asc(clientDevices.sortOrder), asc(clientDevices.id));
      } catch (error) {
        console.error('[data] Clientes carregados sem dispositivos:', error instanceof Error ? error.message : error);
      }
    }
    if (phonesReady) {
      try {
        phoneRows = await db.select({
          id: clientPhones.id,
          clientId: clientPhones.clientId,
          label: clientPhones.label,
          phone: clientPhones.phone,
          sortOrder: clientPhones.sortOrder,
        }).from(clientPhones).where(eq(clientPhones.organizationId, user.organizationId))
          .orderBy(asc(clientPhones.clientId), asc(clientPhones.sortOrder), asc(clientPhones.id));
      } catch (error) {
        console.error('[data] Clientes carregados somente com o telefone principal:', error instanceof Error ? error.message : error);
      }
    }
    let licenseAccounts: Array<{ id: number; name: string; kind: string; archivedAt: string | null }> | null = null;
    let licenses = new Map<number, AppLicense>();
    if (devicesReady && (user.financeAccess || user.platformAdmin) && await ensureAppLicenseBilling()) {
      try {
        const [licenseRows, accounts] = await Promise.all([
          readCurrentAppLicenses(user.organizationId),
          db.select({ id: financeAccounts.id, name: financeAccounts.name, kind: financeAccounts.kind, archivedAt: financeAccounts.archivedAt }).from(financeAccounts)
            .where(eq(financeAccounts.organizationId, user.organizationId)).orderBy(asc(financeAccounts.name)),
        ]);
        licenses = new Map(licenseRows.map(row => [row.deviceId, row]));
        licenseAccounts = accounts;
      } catch { console.error('[data] Clientes carregados sem a situação das licenças.'); }
    }
    const devicesByClient = new Map<number, Array<{ id:number; tv:string; app:string; macAddress:string; device:string; location:string; license?:AppLicense }>>();
    for (const row of deviceRows) {
      const devices = devicesByClient.get(row.clientId) ?? [];
      devices.push({
        id: row.id,
        tv: row.tv,
        app: row.app,
        macAddress: row.macAddress ?? '',
        device: row.device,
        location: row.location,
        license: licenses.get(row.id),
      });
      devicesByClient.set(row.clientId, devices);
    }
    const phonesByClient = new Map<number, Array<{ id:number; label:string; phone:string }>>();
    for (const row of phoneRows) {
      const phones = phonesByClient.get(row.clientId) ?? [];
      phones.push({ id: row.id, label: row.label, phone: row.phone });
      phonesByClient.set(row.clientId, phones);
    }
    const registryCodes = await loadClientRegistryCodes(user.organizationId, clientRows.map(client => client.id)).catch((error: unknown) => {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      console.error('[data] Clientes carregados sem os códigos cadastrais.', code ?? '');
      return new Map<number, number>();
    });
    return json({
      clients: clientRows.map((client) => {
        const subscription = billing?.settings.get(client.id);
        const periods = billing?.periods.get(client.id) ?? [];
        return {
          ...client,
          registryCode: registryCodes.get(client.id) ?? null,
          subscriptionManaged: Boolean(subscription),
          cycle: subscription?.cycle ?? 'monthly',
          cycleAmount: cycleCharge(client.amount, subscription),
          coverage: coverageSummary(client, periods, today),
          canSendCharge: billing !== null && chargeAllowed(client, periods, today),
          phones: phonesByClient.get(client.id) ?? (client.phone ? [{ id: 0, label: 'Principal', phone: client.phone }] : []),
          devices: devicesByClient.get(client.id) ?? [],
        };
      }),
      categories: categoryRows,
      licenseAccounts,
      notes: noteRows,
      settings: Object.fromEntries(settingRows.map((row) => [row.key.slice(row.key.indexOf(':') + 1), row.value])),
    });
  } catch (error) {
    return authErrorResponse(error) ?? json({ error: error instanceof Error ? error.message : 'Falha ao carregar os dados.' }, 500);
  }
}

function registrationObject(value: unknown): Record<string, unknown> | null {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new SubscriptionError('Revise os dados da assinatura inicial.');
  return value as Record<string, unknown>;
}

async function saveDevices(tx: FinanceTx, user: SessionUser, clientId: number, devices: ParsedClientDevice[],
  drafts: Array<ReturnType<typeof parseAppLicenseDraft> | null>, createdAt: string) {
  const org = user.organizationId;
  const scope = and(eq(clientDevices.organizationId, org), eq(clientDevices.clientId, clientId));
  const previous = await tx.select().from(clientDevices).where(scope).for('update');
  const assigned = new Set<number>();
  const assign = (id: number) => {
    if (assigned.has(id)) throw new FinanceError('O mesmo dispositivo foi enviado mais de uma vez.');
    assigned.add(id);
    return id;
  };
  const ids = devices.map(item => {
    if (!item.id) return null;
    if (!previous.some(row => row.id === item.id)) throw new FinanceError('Dispositivo inválido para este cliente.', 409);
    return assign(item.id);
  });
  for (const [index, item] of devices.entries()) {
    if (item.id !== undefined) continue; // Older callers have no ID, while new rows send null.
    const same = previous.find(row => !assigned.has(row.id) && (item.macAddress
      ? row.macAddress === item.macAddress : row.app === item.app && row.tv === item.tv && row.device === item.device && row.location === item.location));
    if (same) ids[index] = assign(same.id);
  }
  if (previous.length) {
    await tx.delete(clientDevices).where(and(scope, assigned.size ? notInArray(clientDevices.id, [...assigned]) : undefined));
    const replacedMacs = previous.filter(row => row.macAddress && assigned.has(row.id)
      && devices[ids.indexOf(row.id)].macAddress !== row.macAddress).map(row => row.id);
    if (replacedMacs.length) {
      await tx.update(clientDevices).set({ macAddress: null }).where(and(scope, inArray(clientDevices.id, replacedMacs)));
    }
  }
  for (const [sortOrder, item] of devices.entries()) {
    const { tv, app, device, location } = item;
    const values = { tv, app, device, location, sortOrder, macAddress: item.macAddress || null };
    let id = ids[sortOrder];
    if (id) {
      await tx.update(clientDevices).set(values).where(and(scope, eq(clientDevices.id, id)));
    } else {
      const [created] = await tx.insert(clientDevices).values({ ...values, organizationId: org, clientId, createdAt }).$returningId();
      id = created.id;
    }
    const draft = drafts[sortOrder];
    if (draft) await applyAppLicense(tx, user, clientId, id, app, draft);
  }
}

async function saveClient(user: SessionUser, body: Record<string, unknown>, updating: boolean) {
  const clientId = updating ? Number(body.id) : null;
  const registration = updating ? null : registrationObject(body.registration);
  const today = saoPauloDateKey();
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const requestedDueDate = textValue(body.dueDate).trim();
  const dueDate = requestedDueDate || (updating ? '' : addDaysToDateKey(today, 30));
  const amountValue = body.amount;
  const amount = amountValue == null || (typeof amountValue === 'string' && !amountValue.trim())
    ? (updating ? 0 : 30)
    : typeof amountValue === 'number' || typeof amountValue === 'string' ? Number(amountValue) : NaN;
  const categoryId = body.categoryId ? Number(body.categoryId) : null;

  if (clientId !== null && (!Number.isSafeInteger(clientId) || clientId <= 0)) {
    return json({ error: 'Cliente inválido.' }, 400);
  }
  if (!name || name.length > 191 || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !Number.isFinite(amount) || amount < 0) {
    return json({ error: 'Preencha nome (até 191 caracteres), vencimento e valor corretamente.' }, 400);
  }
  if (categoryId !== null && (!Number.isSafeInteger(categoryId) || categoryId <= 0)) {
    return json({ error: 'Categoria inválida para esta empresa.' }, 400);
  }

  const subscription = registrationObject(registration?.subscription);
  const payment = registrationObject(registration?.payment);
  const benefit = registrationObject(registration?.benefit);
  const whatsappConsent = registrationObject(registration?.whatsappConsent);
  let registrationRequest: { requestId: string; requestHash: string } | null = null;
  if (registration) {
    const requestId = textValue(registration.requestId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new SubscriptionError('Identificador do cadastro inválido. Abra um novo formulário de cadastro.');
    }
    if (!isDateKey(dueDate)) throw new SubscriptionError('Informe uma data válida para a próxima cobrança.');
    if (subscription || payment || benefit || whatsappConsent) requireSubscriptionPermission(user);
    registrationRequest = {
      requestId: requestId.toLowerCase(),
      requestHash: subscriptionRequestHash({ actorId: user.id, fields: { ...body, duplicateResolution: undefined } }),
    };
    await requireSubscriptionSchema();
  }

  let phones: ReturnType<typeof parseClientPhones>;
  let devices: ReturnType<typeof parseClientDevices>;
  let licenseDrafts: Array<ReturnType<typeof parseAppLicenseDraft> | null>;
  let requestedWhatsapp: string | undefined;
  try {
    phones = parseClientPhones(body.phones, textValue(body.phone).trim(), { required: false });
    devices = parseClientDevices(body.devices);
    licenseDrafts = devices.map(item => item.appBilling == null ? null : parseAppLicenseDraft(item.appBilling, today));
    requestedWhatsapp = body.whatsapp === undefined ? undefined : parseOptionalWhatsapp(body.whatsapp);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Revise os dados do cliente.' }, 400);
  }
  const consentPhone = whatsappConsent && requestedWhatsapp ? normalizeCollectionPhone(requestedWhatsapp) : null;
  const evidence = textValue(whatsappConsent?.evidence).trim();
  if (whatsappConsent && (!consentPhone || evidence.length < 4 || evidence.length > 300 || typeof whatsappConsent.automatic !== 'boolean')) {
    return json({ error: 'Informe um WhatsApp válido e como o cliente autorizou os avisos.' }, 400);
  }
  const collectionReady = (Boolean(whatsappConsent) || (updating && requestedWhatsapp !== undefined)) && await ensureWhatsAppCollectionSchema();
  if (whatsappConsent && !collectionReady) return json({ error: 'Não foi possível registrar a autorização do WhatsApp. Tente novamente.' }, 503);

  const replaceDevices = !updating || body.devices !== undefined;
  const withLicenses = licenseDrafts.some(Boolean);
  if (withLicenses) {
    if (!user.financeAccess && !user.platformAdmin) return json({ error: 'A cobrança de aplicativos requer acesso ao Financeiro.' }, 403);
    if (!updating && !registrationRequest) return json({ error: 'Abra o formulário Cadastrar cliente para salvar o cadastro com licenças.' }, 400);
    if (!await ensureAppLicenseBilling()) return json({ error: 'O Financeiro de aplicativos está temporariamente indisponível.' }, 503);
  }
  const devicesReady = replaceDevices && (updating || devices.length > 0) ? await ensureClientDevicesSchema() : false;
  if ((replaceDevices && devices.length && !devicesReady) || !await ensureClientPhonesSchema()) {
    return json({ error: 'Não foi possível preparar os contatos ou dispositivos. Tente novamente.' }, 503);
  }
  const createInitialPayment = !updating && !registrationRequest && amount > 0;
  if (createInitialPayment && !await ensureFinancialPlanningSchema()) {
    return json({ error: 'Não foi possível preparar o lançamento da primeira mensalidade agora. Tente novamente.' }, 503);
  }
  if (!await ensureCustomerDuplicateSchema()) {
    return json({ error: 'A verificação de duplicidades está temporariamente indisponível. Tente salvar novamente em instantes.' }, 503);
  }
  if (!updating && !await prepareClientRegistryForCreate(user.organizationId)) {
    return json({ error: 'A numeração de clientes está sendo preparada. Tente salvar novamente em instantes.' }, 503);
  }
  const { organizationId } = user;
  return withCustomerDuplicateLock(organizationId, (db, connection) => db.transaction(async (tx) => {
    if (withLicenses) await lockFinanceOrganization(tx, organizationId);
    if (registrationRequest) {
      const [saved] = await tx.select({ clientId: subscriptionEvents.clientId, requestHash: subscriptionEvents.requestHash })
        .from(subscriptionEvents).where(and(eq(subscriptionEvents.organizationId, organizationId),
          eq(subscriptionEvents.requestId, registrationRequest.requestId))).limit(1);
      if (saved) {
        if (saved.requestHash !== registrationRequest.requestHash) {
          throw new SubscriptionError('Este formulário já salvou um cadastro com outros dados. Abra o cliente em Meus Clientes para alterá-lo.', 409);
        }
        if (!await selectClient(tx, organizationId, saved.clientId)) throw new SubscriptionError('O cliente deste cadastro não está disponível.', 409);
        return json({ ok: true, id: saved.clientId, repeated: true });
      }
    }
    const initialBilling = registrationRequest
      ? planClientRegistration({ dueDate, amount }, today, subscription, payment, benefit) : null;
    const clientScope = and(eq(clients.id, clientId ?? 0), eq(clients.organizationId, organizationId));
    let whatsapp = requestedWhatsapp ?? '';
    let previousAmount: number | undefined;
    if (clientId !== null) {
      const [existing] = await tx.select({ whatsapp: clients.whatsapp, dueDate: clients.dueDate, amount: clients.amount }).from(clients)
        .where(clientScope).limit(1).for('update');
      if (!existing) return json({ error: 'Cliente não encontrado.' }, 404);
      whatsapp = requestedWhatsapp ?? existing.whatsapp;
      if (dueDate !== existing.dueDate) return json({ error: 'O vencimento deve ser alterado pela assinatura. Atualize os dados do cadastro antes de continuar.' }, 409);
      if (amount !== existing.amount && !canManageSubscriptions(user)) return json({ error: 'Você não tem permissão para alterar o valor da assinatura.' }, 403);
      previousAmount = existing.amount;
    }
    if (categoryId !== null) {
      const [category] = await tx.select({ id: categories.id }).from(categories)
        .where(and(eq(categories.id, categoryId), eq(categories.organizationId, organizationId))).limit(1);
      if (!category) return json({ error: 'Categoria inválida para esta empresa.' }, 400);
    }

    const service = new CustomerDuplicateDetectionService(organizationId, tx);
    const detection = await service.detect({ name, phones: phones.map((item) => item.phone), whatsapp, excludeClientId: clientId });
    const resolution = validateCustomerDuplicateResolution(detection, duplicateResolutionFrom(body.duplicateResolution));
    if (!resolution.valid) {
      await service.recordDecision(user, { clientId, decision: 'blocked', detection });
      return json({ error: resolution.error, code: 'CUSTOMER_DUPLICATE', duplicate: detection }, 409);
    }

    const macAddresses = devices.map((device) => device.macAddress).filter(Boolean);
    if (macAddresses.length) {
      const [conflicting] = await tx.select({ macAddress: clientDevices.macAddress }).from(clientDevices)
        .where(and(
          eq(clientDevices.organizationId, organizationId),
          clientId === null ? undefined : ne(clientDevices.clientId, clientId),
          inArray(clientDevices.macAddress, macAddresses),
        )).limit(1);
      if (conflicting) return json({ error: `O MAC ${conflicting.macAddress} já pertence a outro cliente desta empresa.` }, 409);
    }

    const createdAt = new Date().toISOString();
    const clientValues = {
      name, phone: phones[0]?.phone ?? '', whatsapp, dueDate: initialBilling?.dueDate ?? dueDate, amount, categoryId,
      telegramChatId: textValue(body.telegramChatId).trim() || null,
      observation: textValue(body.observation).trim(),
    };
    let savedId: number;
    if (clientId === null) {
      const registryCode = await reserveClientRegistryCode(connection, organizationId);
      const paidOn = initialBilling?.advance?.receipt?.paidOn;
      const lastPaidAt = paidOn && paidOn !== today ? `${paidOn}T15:00:00.000Z` : paidOn || createInitialPayment ? createdAt : null;
      const [created] = await tx.insert(clients).values({
        ...clientValues, organizationId, createdAt, lastPaidAt,
      }).$returningId();
      savedId = created.id;
      await saveClientRegistryCode(connection, organizationId, savedId, registryCode);
      if (whatsappConsent && consentPhone) {
        await initialCollectionConsent(tx, user, savedId, consentPhone, evidence, whatsappConsent.automatic === true, createdAt);
      }
    } else {
      await tx.update(clients).set(clientValues).where(clientScope);
      if (collectionReady && requestedWhatsapp !== undefined) {
        await revokeChangedCollectionPhone(tx, organizationId, clientId, whatsapp, createdAt, user.id);
      }
      await tx.delete(clientPhones).where(and(
        eq(clientPhones.organizationId, organizationId), eq(clientPhones.clientId, clientId),
      ));
      savedId = clientId;
    }
    if (phones.length) {
      await tx.insert(clientPhones).values(phones.map((item, sortOrder) => ({
        ...item, organizationId, clientId: savedId, sortOrder, createdAt,
      })));
    }
    if (replaceDevices && devicesReady) await saveDevices(tx, user, savedId, devices, licenseDrafts, createdAt);
    if (registrationRequest && initialBilling) {
      await recordClientRegistration(tx, user, { id: savedId, name }, initialBilling, registrationRequest, createdAt);
    } else if (createInitialPayment) {
      const transactionDate = today;
      const [payment] = await tx.insert(financialTransactions).values({
        organizationId, clientId: savedId, createdBy: user.id,
        type: 'income', category: 'Mensalidade de cliente', description: `Primeira mensalidade de ${name}`,
        amount, transactionDate, status: 'realized', settledDate: transactionDate,
        source: 'client_initial_payment', createdAt,
      }).$returningId();
      await queueOperationalPayment(tx, organizationId, payment.id, createdAt);
    }

    if (detection.requiresResolution) {
      await service.recordDecision(user, {
        clientId: savedId, decision: 'confirmed_distinct', detection, justification: resolution.justification,
      });
    }
    const priceChange = previousAmount !== undefined && previousAmount !== amount
      ? `Valor mensal ${previousAmount.toFixed(2)} → ${amount.toFixed(2)}` : null;
    if (priceChange) {
      await writeAudit(user, 'subscription_price', 'client', savedId, priceChange, tx);
    }
    await writeAudit(user, updating ? 'update_client' : 'create_client', 'client', savedId,
      `${name} · ${phones.length} telefone(s)`, tx, { notify: !priceChange });
    return json({ ok: true, id: savedId });
  }), clientId);
}

async function legacyRenewal(user: SessionUser, body: Record<string, unknown>) {
  const clientId = validSubscriptionId(body.id);
  requireSubscriptionPermission(user);
  await requireSubscriptionSchema();
  const values = { action: 'renew', expectedDueDate: body.dueDate };
  const preview = await previewSubscription(user, clientId, values);
  if (preview.pending.length) {
    throw new SubscriptionError('Há cobranças planejadas para revisar. Use Receber e renovar na assinatura.', 409);
  }
  const result = await commitSubscription(user, clientId, { ...values, previewToken: preview.token, requestId: randomUUID() });
  dispatchOperationalNotifications(user.organizationId);
  return json(result);
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    const body = await request.json() as Record<string, unknown>;
    const db = getDb();
    const action = textValue(body.action);

    if (action === 'createClient' || action === 'updateClient') {
      const response = await saveClient(user, body, action === 'updateClient');
      if (response.ok) dispatchOperationalNotifications(user.organizationId);
      return response;
    } else if (action === 'deleteClient') {
      const id = validSubscriptionId(body.id);
      await withClientBillingLock(user.organizationId, id, locked => locked.transaction(async tx => {
        const [deleted] = await tx.delete(clients).where(subscriptionClientScope(user.organizationId, id));
        await writeAudit(user, 'delete_client', 'client', id, '', tx, { notify: deleted.affectedRows > 0 });
      }));
    } else if (action === 'renewClient') {
      return await legacyRenewal(user, body);
    } else if (action === 'setClientBlock') {
      const id = validSubscriptionId(body.id);
      const blockStatus = (typeof body.blockStatus === 'string' ? body.blockStatus : '') as ClientBlockStatus;
      const allowedStatuses: ClientBlockStatus[] = ['active', 'temporary_blocked', 'permanently_blocked'];
      if (!allowedStatuses.includes(blockStatus)) {
        return json({ error: 'Cliente ou tipo de bloqueio inválido.' }, 400);
      }
      await requireSubscriptionSchema();
      await withClientBillingLock(user.organizationId, id, locked => locked.transaction(async tx => {
        const existing = await selectClient(tx, user.organizationId, id, true);
        if (!existing) throw new SubscriptionError('Cliente não encontrado.', 404);
        if (existing.blockStatus === 'cancelled') throw new SubscriptionError('Reative a assinatura em Gerenciar assinatura.', 409);
        const today = saoPauloDateKey();
        const { periods } = await loadClientBilling(tx, user.organizationId, id, today);
        if (blockStatus !== 'active' && (isBillingReliefActive(existing) || currentCoverage(periods, today))) {
          throw new SubscriptionError('O acesso possui cobertura vigente e está protegido contra bloqueio.', 409);
        }
        if (blockStatus === 'permanently_blocked' && overdueDays(existing.dueDate) <= PAYMENT_GRACE_DAYS) {
          throw new SubscriptionError(`O bloqueio definitivo só fica disponível após os ${PAYMENT_GRACE_DAYS} dias de carência.`);
        }
        await tx.update(clients).set({
          blockStatus, blockedAt: blockStatus === 'active' ? null : new Date().toISOString(),
        }).where(subscriptionClientScope(user.organizationId, id));
        const label = blockStatus === 'active' ? 'desbloqueado' : blockStatus === 'temporary_blocked' ? 'bloqueio temporário' : 'bloqueio definitivo';
        await writeAudit(user, 'set_client_block', 'client', id, `${existing.name}: ${label}`, tx, { notify: existing.blockStatus !== blockStatus });
      }));
    } else if (action === 'setClientBillingRelief') {
      const id = validSubscriptionId(body.id);
      requireSubscriptionPermission(user);
      await requireSubscriptionSchema();
      const mode = typeof body.mode === 'string' ? body.mode : '';
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      const endsAt = typeof body.endsAt === 'string' ? body.endsAt.trim() : '';
      const allowedModes = ['normal', 'courtesy', 'exempt_until', 'exempt_indefinite'];
      if (!allowedModes.includes(mode)) {
        return json({ error: 'Cliente ou tipo de cortesia/isenção inválido.' }, 400);
      }
      if (!reason || reason.length > 500) throw new SubscriptionError('Informe o motivo da alteração (até 500 caracteres).');
      const today = saoPauloDateKey();
      if (mode === 'exempt_until' && (!isDateKey(endsAt) || endsAt < today)) {
        throw new SubscriptionError('Informe uma data final válida, igual ou posterior a hoje.');
      }
      if (mode === 'courtesy') {
        const values = { action: 'credit', creditKind: 'courtesy', unit: 'months', quantity: 1, reason };
        const preview = await previewSubscription(user, id, values);
        if (preview.pending.length) throw new SubscriptionError('Revise as cobranças planejadas em Conceder cortesia na assinatura.', 409);
        const result = await commitSubscription(user, id, { ...values, previewToken: preview.token, requestId: randomUUID() });
        if (!result.repeated) dispatchOperationalNotifications(user.organizationId);
        return json(result);
      }
      await withClientBillingLock(user.organizationId, id, locked => locked.transaction(async tx => {
        const existing = await selectClient(tx, user.organizationId, id, true);
        if (!existing) throw new SubscriptionError('Cliente não encontrado.', 404);
        const { settings: subscription, periods } = await loadClientBilling(tx, user.organizationId, id, today);
        const protectedDue = periods.reduce((latest, period) => period.endsBefore > latest ? period.endsBefore : latest, existing.dueDate);
        const isResuming = mode === 'normal';
        const nextDue = isResuming && protectedDue < today ? today : protectedDue;
        const endOfExemption = mode === 'exempt_until' ? addDaysToDateKey(endsAt, 1) : null;
        const dueDate = endOfExemption && endOfExemption > nextDue ? endOfExemption : nextDue;
        const values = {
          dueDate, billingStatus: isResuming ? 'normal' : 'exempt', billingReason: isResuming ? '' : reason,
          billingStartedAt: isResuming ? null : new Date().toISOString(),
          billingEndsAt: mode === 'exempt_until' ? endsAt : null,
          blockStatus: existing.blockStatus === 'cancelled' ? 'cancelled' : 'active',
          blockedAt: existing.blockStatus === 'cancelled' ? existing.blockedAt : null,
        };
        await tx.update(clients).set(values).where(subscriptionClientScope(user.organizationId, id));
        const previous = subscription ?? legacySubscription(existing.dueDate);
        const updated = {
          ...previous, revision: previous.revision + 1,
          ...(dueDate !== existing.dueDate ? { anchorDay: Number(dueDate.slice(8, 10)) } : {}),
        };
        await tx.insert(clientSubscriptions).values({ clientId: id, organizationId: user.organizationId, ...updated })
          .onDuplicateKeyUpdate({ set: updated });
        const eventId = randomUUID();
        await tx.insert(subscriptionEvents).values({
          organizationId: user.organizationId, clientId: id, actorId: user.id, action: 'relief', reason,
          requestId: eventId, requestHash: eventId, createdAt: new Date().toISOString(),
          beforeState: JSON.stringify({ ...previous, dueDate: existing.dueDate, billingStatus: existing.billingStatus,
            billingReason: existing.billingReason, billingEndsAt: existing.billingEndsAt, blockStatus: existing.blockStatus }),
          afterState: JSON.stringify({ ...updated, ...values }),
        });
        await writeAudit(user, 'set_client_billing_relief', 'client', id,
          `${existing.billingStatus} (${existing.billingEndsAt ?? 'sem prazo'}) → ${values.billingStatus} (${values.billingEndsAt ?? 'sem prazo'}). Vencimento ${existing.dueDate} → ${dueDate}. ${reason}`, tx);
      }));
    } else if (action === 'createCategory') {
      const name = textValue(body.name).trim();
      if (!name) return json({ error: 'Informe o nome da categoria.' }, 400);
      const [created] = await db.insert(categories).ignore().values({ organizationId: user.organizationId, name });
      await writeAudit(user, 'create_category', 'category', null, name, db, { notify: created.affectedRows > 0 });
    } else if (action === 'deleteCategory') {
      const id = Number(body.id);
      await db.transaction(async (tx) => {
        await tx.update(clients).set({ categoryId: null }).where(and(eq(clients.categoryId, id), eq(clients.organizationId, user.organizationId)));
        const [deleted] = await tx.delete(categories).where(and(eq(categories.id, id), eq(categories.organizationId, user.organizationId)));
        await writeAudit(user, 'delete_category', 'category', id, '', tx, { notify: deleted.affectedRows > 0 });
      });
    } else if (action === 'createNote') {
      const title = textValue(body.title).trim();
      const content = textValue(body.content).trim();
      if (!title || !content) return json({ error: 'Informe título e conteúdo da nota.' }, 400);
      const [created] = await db.insert(notes).values({ organizationId: user.organizationId, title, content, createdAt: new Date().toISOString() }).$returningId();
      await writeAudit(user, 'create_note', 'note', created.id, title);
    } else if (action === 'deleteNote') {
      const id = Number(body.id);
      const [deleted] = await db.delete(notes).where(and(eq(notes.id, id), eq(notes.organizationId, user.organizationId)));
      await writeAudit(user, 'delete_note', 'note', id, '', db, { notify: deleted.affectedRows > 0 });
    } else if (action === 'saveSettings') {
      if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
        return json({ error: 'Configuração inválida.' }, 400);
      }
      const entries = Object.entries(body.values as Record<string, unknown>).slice(0, 40);
      const dueNotice = entries.find(([key]) => key === clientDueNoticeKey);
      const billingSettings = new Set(['reminderDays', 'daysBefore', 'sendCount', 'sendTime1', 'sendTime2', 'sendTime3', 'weekdays', 'whatsappEnabled', 'sendLateMessages', 'lateFrequencyDays', clientDueNoticeKey]);
      if (entries.some(([key]) => billingSettings.has(key))) requireSubscriptionPermission(user);
      if (dueNotice && !isClientDueNoticeChoice(dueNotice[1])) return json({ error: 'Selecione uma antecedência de 3 ou 5 dias.' }, 400);
      for (const [key, value] of entries) {
        if (!/^[a-zA-Z][a-zA-Z0-9]{0,49}$/.test(key)) continue;
        const scopedKey = `${user.organizationId}:${key}`;
        const settingValue = textValue(value).slice(0, 5000);
        await db.insert(settings).values({ key: scopedKey, value: settingValue })
          .onDuplicateKeyUpdate({ set: { value: settingValue } });
      }
      await writeAudit(user, 'save_settings', 'settings', null, entries.map(([key]) => key).join(', '));
      if (dueNotice && entries.length === 1) return json({ ok: true });
    } else {
      return json({ error: 'Ação desconhecida.' }, 400);
    }
    dispatchOperationalNotifications(user.organizationId);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof CustomerDuplicateLockTimeoutError) return json({ error: error.message }, 503);
    if (error instanceof FinanceError) return json({ error: error.message }, error.status);
    return authErrorResponse(error) ?? subscriptionErrorResponse(error)
      ?? json({ error: error instanceof Error ? error.message : 'Falha ao salvar.' }, 500);
  }
}
