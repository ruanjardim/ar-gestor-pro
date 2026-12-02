import { and, asc, eq, inArray, like, ne } from 'drizzle-orm';
import {
  CustomerDuplicateLockTimeoutError,
  clientWhatsappSelection,
  ensureClientDevicesSchema,
  ensureClientPhonesSchema,
  ensureCustomerDuplicateSchema,
  ensureFinancialPlanningSchema,
  getDb,
  migrateLegacyClientDevices,
  migrateLegacyClientPhones,
  withCustomerDuplicateLock,
} from '@/db';
import { categories, clientDevices, clientPhones, clients, financialTransactions, notes, settings } from '@/db/schema';
import { authErrorResponse, ensureSameOrigin, requireUser, writeAudit, type SessionUser } from '@/lib/auth';
import { addDaysToDateKey, saoPauloDateKey } from '@/lib/business-date';
import { parseClientDevices } from '@/lib/client-device';
import { parseClientPhones } from '@/lib/client-phone';
import { isBillingReliefActive, overdueDays, PAYMENT_GRACE_DAYS, type ClientBlockStatus } from '@/lib/client-status';
import {
  validateCustomerDuplicateResolution,
  type CustomerDuplicateResolution,
} from '@/lib/customer-duplicate-detection';
import { CustomerDuplicateDetectionService } from '@/lib/customer-duplicate-detection-service';
import { formatBrazilianPhone, isValidBrazilianPhone } from '@/lib/phone';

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
  if (!isValidBrazilianPhone(whatsapp)) throw new Error('Revise o WhatsApp. Informe DDD e número.');
  return formatBrazilianPhone(whatsapp);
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
    const devicesByClient = new Map<number, Array<{ id:number; tv:string; app:string; macAddress:string; device:string; location:string }>>();
    for (const row of deviceRows) {
      const devices = devicesByClient.get(row.clientId) ?? [];
      devices.push({
        id: row.id,
        tv: row.tv,
        app: row.app,
        macAddress: row.macAddress ?? '',
        device: row.device,
        location: row.location,
      });
      devicesByClient.set(row.clientId, devices);
    }
    const phonesByClient = new Map<number, Array<{ id:number; label:string; phone:string }>>();
    for (const row of phoneRows) {
      const phones = phonesByClient.get(row.clientId) ?? [];
      phones.push({ id: row.id, label: row.label, phone: row.phone });
      phonesByClient.set(row.clientId, phones);
    }
    return json({
      clients: clientRows.map((client) => ({
        ...client,
        phones: phonesByClient.get(client.id) ?? (client.phone ? [{ id: 0, label: 'Principal', phone: client.phone }] : []),
        devices: devicesByClient.get(client.id) ?? [],
      })),
      categories: categoryRows,
      notes: noteRows,
      settings: Object.fromEntries(settingRows.map((row) => [row.key.slice(row.key.indexOf(':') + 1), row.value])),
    });
  } catch (error) {
    return authErrorResponse(error) ?? json({ error: error instanceof Error ? error.message : 'Falha ao carregar os dados.' }, 500);
  }
}

async function saveClient(user: SessionUser, body: Record<string, unknown>, updating: boolean) {
  const clientId = updating ? Number(body.id) : null;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const requestedDueDate = textValue(body.dueDate).trim();
  const dueDate = requestedDueDate || (updating ? '' : addDaysToDateKey(saoPauloDateKey(), 30));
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

  let phones: ReturnType<typeof parseClientPhones>;
  let devices: ReturnType<typeof parseClientDevices>;
  let requestedWhatsapp: string | undefined;
  try {
    phones = parseClientPhones(body.phones, textValue(body.phone).trim(), { required: false });
    devices = parseClientDevices(body.devices);
    requestedWhatsapp = body.whatsapp === undefined ? undefined : parseOptionalWhatsapp(body.whatsapp);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Revise os dados do cliente.' }, 400);
  }

  const replaceDevices = !updating || body.devices !== undefined;
  const devicesReady = replaceDevices && (updating || devices.length > 0) ? await ensureClientDevicesSchema() : false;
  if ((replaceDevices && devices.length && !devicesReady) || !await ensureClientPhonesSchema()) {
    return json({ error: 'Não foi possível preparar os contatos ou dispositivos. Tente novamente.' }, 503);
  }
  const createInitialPayment = !updating && amount > 0;
  if (createInitialPayment && !await ensureFinancialPlanningSchema()) {
    return json({ error: 'Não foi possível preparar o lançamento da primeira mensalidade agora. Tente novamente.' }, 503);
  }
  if (!await ensureCustomerDuplicateSchema()) {
    return json({ error: 'A verificação de duplicidades está temporariamente indisponível. Tente salvar novamente em instantes.' }, 503);
  }

  const { organizationId } = user;
  return withCustomerDuplicateLock(organizationId, (db) => db.transaction(async (tx) => {
    const clientScope = and(eq(clients.id, clientId ?? 0), eq(clients.organizationId, organizationId));
    let whatsapp = requestedWhatsapp ?? '';
    if (clientId !== null) {
      const [existing] = await tx.select({ whatsapp: clients.whatsapp }).from(clients)
        .where(clientScope).limit(1).for('update');
      if (!existing) return json({ error: 'Cliente não encontrado.' }, 404);
      whatsapp = requestedWhatsapp ?? existing.whatsapp;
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
      name, phone: phones[0]?.phone ?? '', whatsapp, dueDate, amount, categoryId,
      telegramChatId: textValue(body.telegramChatId).trim() || null,
      observation: textValue(body.observation).trim(),
    };
    let savedId: number;
    if (clientId === null) {
      const [created] = await tx.insert(clients).values({
        ...clientValues, organizationId, createdAt, lastPaidAt: createInitialPayment ? createdAt : null,
      }).$returningId();
      savedId = created.id;
    } else {
      await tx.update(clients).set(clientValues).where(clientScope);
      await tx.delete(clientPhones).where(and(
        eq(clientPhones.organizationId, organizationId), eq(clientPhones.clientId, clientId),
      ));
      if (replaceDevices && devicesReady) {
        await tx.delete(clientDevices).where(and(
          eq(clientDevices.organizationId, organizationId), eq(clientDevices.clientId, clientId),
        ));
      }
      savedId = clientId;
    }
    if (phones.length) {
      await tx.insert(clientPhones).values(phones.map((item, sortOrder) => ({
        ...item, organizationId, clientId: savedId, sortOrder, createdAt,
      })));
    }
    if (replaceDevices && devices.length) {
      await tx.insert(clientDevices).values(devices.map((item, sortOrder) => ({
        ...item, organizationId, clientId: savedId, macAddress: item.macAddress || null, sortOrder, createdAt,
      })));
    }
    if (createInitialPayment) {
      const transactionDate = saoPauloDateKey();
      await tx.insert(financialTransactions).values({
        organizationId, clientId: savedId, createdBy: user.id,
        type: 'income', category: 'Mensalidade de cliente', description: `Primeira mensalidade de ${name}`,
        amount, transactionDate, status: 'realized', settledDate: transactionDate,
        source: 'client_initial_payment', createdAt,
      });
    }

    if (detection.requiresResolution) {
      await service.recordDecision(user, {
        clientId: savedId, decision: 'confirmed_distinct', detection, justification: resolution.justification,
      });
    }
    await writeAudit(user, updating ? 'update_client' : 'create_client', 'client', savedId, `${name} · ${phones.length} telefone(s)`, tx);
    return json({ ok: true, id: savedId });
  }));
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    const body = await request.json() as Record<string, unknown>;
    const db = getDb();
    const action = textValue(body.action);

    if (action === 'createClient' || action === 'updateClient') {
      return await saveClient(user, body, action === 'updateClient');
    } else if (action === 'deleteClient') {
      const id = Number(body.id);
      await db.delete(clients).where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId)));
      await writeAudit(user, 'delete_client', 'client', id);
    } else if (action === 'renewClient') {
      const id = Number(body.id);
      if (!Number.isInteger(id)) return json({ error: 'Cliente inválido.' }, 400);
      const [existing] = await db.select({ id: clients.id, name: clients.name, amount: clients.amount, dueDate: clients.dueDate }).from(clients)
        .where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId))).limit(1);
      if (!existing) return json({ error: 'Cliente não encontrado.' }, 404);
      if (!await ensureFinancialPlanningSchema()) return json({ error: 'Não foi possível preparar o lançamento financeiro agora. Tente novamente.' }, 503);
      const date = new Date(existing.dueDate + 'T12:00:00');
      if (Number.isNaN(date.getTime())) return json({ error: 'Vencimento do cliente inválido.' }, 400);
      date.setMonth(date.getMonth() + 1);
      const paidAt = new Date().toISOString();
      const transactionDate = saoPauloDateKey();
      await db.transaction(async (tx) => {
        await tx.update(clients).set({
          dueDate: date.toISOString().slice(0, 10),
          blockStatus: 'active',
          blockedAt: null,
          lastPaidAt: paidAt,
          billingStatus: 'normal',
          billingReason: '',
          billingStartedAt: null,
          billingEndsAt: null,
        })
          .where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId)));
        await tx.insert(financialTransactions).values({
          organizationId: user.organizationId,
          clientId: existing.id,
          createdBy: user.id,
          type: 'income',
          category: 'Mensalidade de cliente',
          description: `Recebimento de ${existing.name}`,
          amount: existing.amount,
          transactionDate,
          status: 'realized',
          settledDate: transactionDate,
          source: 'client_payment',
          createdAt: new Date().toISOString(),
        });
      });
      await writeAudit(user, 'renew_client', 'client', id, date.toISOString().slice(0, 10));
    } else if (action === 'setClientBlock') {
      const id = Number(body.id);
      const blockStatus = (typeof body.blockStatus === 'string' ? body.blockStatus : '') as ClientBlockStatus;
      const allowedStatuses: ClientBlockStatus[] = ['active', 'temporary_blocked', 'permanently_blocked'];
      if (!Number.isInteger(id) || !allowedStatuses.includes(blockStatus)) {
        return json({ error: 'Cliente ou tipo de bloqueio inválido.' }, 400);
      }
      const [existing] = await db.select({
        id: clients.id, name: clients.name, dueDate: clients.dueDate,
        billingStatus: clients.billingStatus, billingEndsAt: clients.billingEndsAt,
      }).from(clients)
        .where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId))).limit(1);
      if (!existing) return json({ error: 'Cliente não encontrado.' }, 404);
      if (blockStatus !== 'active' && isBillingReliefActive(existing)) {
        return json({ error: 'Clientes com cortesia ou isenção ativa não podem ser bloqueados.' }, 400);
      }
      if (blockStatus === 'permanently_blocked' && overdueDays(existing.dueDate) <= PAYMENT_GRACE_DAYS) {
        return json({ error: `O bloqueio definitivo só fica disponível após os ${PAYMENT_GRACE_DAYS} dias de carência.` }, 400);
      }
      await db.update(clients).set({
        blockStatus,
        blockedAt: blockStatus === 'active' ? null : new Date().toISOString(),
      }).where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId)));
      const label = blockStatus === 'active' ? 'desbloqueado' : blockStatus === 'temporary_blocked' ? 'bloqueio temporário' : 'bloqueio definitivo';
      await writeAudit(user, 'set_client_block', 'client', id, `${existing.name}: ${label}`);
    } else if (action === 'setClientBillingRelief') {
      const id = Number(body.id);
      const mode = typeof body.mode === 'string' ? body.mode : '';
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      const endsAt = typeof body.endsAt === 'string' ? body.endsAt.trim() : '';
      const allowedModes = ['normal', 'courtesy', 'exempt_until', 'exempt_indefinite'];
      if (!Number.isInteger(id) || !allowedModes.includes(mode)) {
        return json({ error: 'Cliente ou tipo de cortesia/isenção inválido.' }, 400);
      }
      const [existing] = await db.select({ id: clients.id, name: clients.name, dueDate: clients.dueDate }).from(clients)
        .where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId))).limit(1);
      if (!existing) return json({ error: 'Cliente não encontrado.' }, 404);

      if (mode === 'normal') {
        const resumedDueDate = existing.dueDate < saoPauloDateKey() ? saoPauloDateKey() : existing.dueDate;
        await db.update(clients).set({
          dueDate: resumedDueDate,
          billingStatus: 'normal', billingReason: '', billingStartedAt: null, billingEndsAt: null,
          blockStatus: 'active', blockedAt: null,
        }).where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId)));
        await writeAudit(user, 'set_client_billing_relief', 'client', id, `${existing.name}: cobrança normal em ${resumedDueDate}`);
      } else {
        if (!reason || reason.length > 500) return json({ error: 'Informe o motivo da cortesia ou isenção (até 500 caracteres).' }, 400);
        const startedAt = new Date().toISOString();
        const billingStatus: 'courtesy' | 'exempt' = mode === 'courtesy' ? 'courtesy' : 'exempt';
        let billingEndsAt: string | null = null;
        let dueDate = existing.dueDate;

        if (mode === 'courtesy') {
          const nextDueDate = new Date(`${existing.dueDate}T12:00:00`);
          if (Number.isNaN(nextDueDate.getTime())) return json({ error: 'Vencimento do cliente inválido.' }, 400);
          nextDueDate.setMonth(nextDueDate.getMonth() + 1);
          dueDate = nextDueDate.toISOString().slice(0, 10);
          billingEndsAt = dueDate;
        } else if (mode === 'exempt_until') {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(endsAt) || Number.isNaN(new Date(`${endsAt}T12:00:00`).getTime()) || endsAt < saoPauloDateKey()) {
            return json({ error: 'Informe uma data final válida, igual ou posterior a hoje.' }, 400);
          }
          billingEndsAt = endsAt;
          dueDate = endsAt;
        }

        await db.update(clients).set({
          dueDate, billingStatus, billingReason: reason, billingStartedAt: startedAt, billingEndsAt,
          blockStatus: 'active', blockedAt: null,
        }).where(and(eq(clients.id, id), eq(clients.organizationId, user.organizationId)));
        const period = mode === 'courtesy' ? `cortesia até ${billingEndsAt}` : mode === 'exempt_until' ? `isenção até ${billingEndsAt}` : 'isenção sem prazo';
        await writeAudit(user, 'set_client_billing_relief', 'client', id, `${existing.name}: ${period} · ${reason}`);
      }
    } else if (action === 'createCategory') {
      const name = textValue(body.name).trim();
      if (!name) return json({ error: 'Informe o nome da categoria.' }, 400);
      await db.insert(categories).ignore().values({ organizationId: user.organizationId, name });
      await writeAudit(user, 'create_category', 'category', null, name);
    } else if (action === 'deleteCategory') {
      const id = Number(body.id);
      await db.transaction(async (tx) => {
        await tx.update(clients).set({ categoryId: null }).where(and(eq(clients.categoryId, id), eq(clients.organizationId, user.organizationId)));
        await tx.delete(categories).where(and(eq(categories.id, id), eq(categories.organizationId, user.organizationId)));
      });
      await writeAudit(user, 'delete_category', 'category', id);
    } else if (action === 'createNote') {
      const title = textValue(body.title).trim();
      const content = textValue(body.content).trim();
      if (!title || !content) return json({ error: 'Informe título e conteúdo da nota.' }, 400);
      const [created] = await db.insert(notes).values({ organizationId: user.organizationId, title, content, createdAt: new Date().toISOString() }).$returningId();
      await writeAudit(user, 'create_note', 'note', created.id, title);
    } else if (action === 'deleteNote') {
      const id = Number(body.id);
      await db.delete(notes).where(and(eq(notes.id, id), eq(notes.organizationId, user.organizationId)));
      await writeAudit(user, 'delete_note', 'note', id);
    } else if (action === 'saveSettings') {
      if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
        return json({ error: 'Configuração inválida.' }, 400);
      }
      const entries = Object.entries(body.values as Record<string, unknown>).slice(0, 40);
      for (const [key, value] of entries) {
        if (!/^[a-zA-Z][a-zA-Z0-9]{0,49}$/.test(key)) continue;
        const scopedKey = `${user.organizationId}:${key}`;
        const settingValue = textValue(value).slice(0, 5000);
        await db.insert(settings).values({ key: scopedKey, value: settingValue })
          .onDuplicateKeyUpdate({ set: { value: settingValue } });
      }
      await writeAudit(user, 'save_settings', 'settings', null, entries.map(([key]) => key).join(', '));
    } else {
      return json({ error: 'Ação desconhecida.' }, 400);
    }
    return json({ ok: true });
  } catch (error) {
    if (error instanceof CustomerDuplicateLockTimeoutError) return json({ error: error.message }, 503);
    return authErrorResponse(error) ?? json({ error: error instanceof Error ? error.message : 'Falha ao salvar.' }, 500);
  }
}
