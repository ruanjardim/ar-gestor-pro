import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import {
  clientWhatsappSelection, ensureOperationalNotificationSchema, ensureWhatsAppCollectionSchema,
  withClientBillingLock, withWhatsAppCollectionJobLock, type Database,
} from '@/db';
import {
  billingNotificationClaims, clients, financialTransactions, financeEntryDetails, messageLogs, operationalNotifications, organizations, subscriptionEvents,
  whatsappCollectionContacts as contacts, whatsappCollectionMessages as messages, whatsappCollectionSettings as settings,
} from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import { isDateKey } from '@/lib/business-date';
import { financeSources, ledgerCents } from '@/lib/enterprise-finance';
import { isOperationalPayment } from '@/lib/operational-payment-outbox';
import { cancelledChargeAction } from '@/lib/subscription-service';
import {
  activeCollectionContact, collectionClient, collectionContext, collectionPayments, openCollectionCharges, realizedRenewal,
  requireCollectionSchema, type CollectionContact,
} from '@/lib/whatsapp-collection-state';
import {
  collectionDate, collectionLocalTime, collectionMoney, collectionTemplates, isReminderKind, paymentSchedule, receiptRule, reminderOffsets,
  reminderSchedule, type CollectionKind, type ReminderRule,
} from '@/lib/whatsapp-collection-rules';
import { sendOfficialWhatsApp, WhatsAppCollectionError } from '@/lib/whatsapp-cloud';

type Message = typeof messages.$inferSelect;
type Planned = Pick<typeof messages.$inferInsert, 'eventKey' | 'clientId' | 'kind' | 'dueDate' | 'paymentId' | 'scheduledFor' | 'amountCents'>;
const maxAttempts = 3;
const maximumJobMessages = 6;
const paymentWindow = 48 * 60 * 60 * 1000;
const jobDeadline = 28_000;

function automaticStart(contact: CollectionContact, enabledAt: string) {
  return [contact.consentAt, contact.automaticSince ?? contact.consentAt, enabledAt].sort().at(-1)!;
}

async function synchronizeQueue(db: Database, organizationId: number, context: Awaited<ReturnType<typeof collectionContext>>, now: Date) {
  const enabledAt = context.row?.enabledAt;
  if (!context.row?.enabled || !enabledAt || !context.credentials) return;
  const iso = now.toISOString();
  const today = collectionLocalTime(now).slice(0, 10);
  const whatsapp = await clientWhatsappSelection();
  const [charges, clientContacts, queued, recentPayments] = await Promise.all([
    openCollectionCharges(organizationId, today, db),
    db.select({ id: clients.id, whatsapp, contact: contacts }).from(contacts).innerJoin(clients, and(
      eq(clients.id, contacts.clientId), eq(clients.organizationId, organizationId),
    )).where(and(eq(contacts.organizationId, organizationId), eq(contacts.automatic, true), isNull(contacts.revokedAt))),
    db.select().from(messages).where(and(eq(messages.organizationId, organizationId), eq(messages.state, 'scheduled'), isNull(messages.requestedBy))),
    context.rules.payment.enabled
      ? collectionPayments(db, organizationId, [enabledAt, new Date(now.getTime() - paymentWindow).toISOString()].sort().at(-1)!, 100, true) : [],
  ]);
  const eligibleContacts = new Map(clientContacts.flatMap(({ id, whatsapp: number, contact }) =>
    activeCollectionContact(contact, number) ? [[id, contact] as const] : []));
  const plan = new Map<string, Planned>();
  for (const charge of charges) {
    const contact = eligibleContacts.get(charge.clientId);
    if (!contact) continue;
    const start = collectionLocalTime(new Date(automaticStart(contact, enabledAt)));
    for (const kind of Object.keys(reminderOffsets) as ReminderRule[]) {
      const rule = context.rules[kind];
      const scheduledFor = reminderSchedule(charge.dueDate, kind, rule.time);
      if (!rule.enabled || !context.approved.includes(kind) || scheduledFor.slice(0, 10) < today || scheduledFor < start) continue;
      const eventKey = `due:${charge.clientId}:${charge.dueDate}:${kind}`;
      plan.set(eventKey, { eventKey, clientId: charge.clientId, kind, dueDate: charge.dueDate, scheduledFor, amountCents: charge.cents });
    }
  }
  for (const row of recentPayments) {
    const contact = eligibleContacts.get(row.clientId);
    if (!contact || row.recordedAt < automaticStart(contact, enabledAt)) continue;
    const kind = realizedRenewal(row.event) ? 'renewal' : 'payment';
    if (!context.approved.includes(kind)) continue;
    const eventKey = 'payment:' + row.id;
    plan.set(eventKey, {
      eventKey, kind, clientId: row.clientId, paymentId: row.id, scheduledFor: paymentSchedule(row.recordedAt, context.rules.payment.time),
      amountCents: ledgerCents(row.entry.amount),
    });
  }
  const existing = new Map(queued.map(row => [row.eventKey, row]));
  const cancellations = queued.filter(row => receiptRule(row.kind as CollectionKind)
    ? !context.rules.payment.enabled || !eligibleContacts.has(row.clientId)
    : !plan.has(row.eventKey)).map(row => row.id);
  if (cancellations.length) await db.update(messages).set({
    state: 'canceled', reason: 'O saldo, vencimento, horário ou autorização da cobrança foi alterado.', updatedAt: iso,
  }).where(and(eq(messages.organizationId, organizationId), eq(messages.state, 'scheduled'), isNull(messages.requestedBy), inArray(messages.id, cancellations)));

  const missing = [...plan.values()].filter(row => !existing.has(row.eventKey));
  for (let index = 0; index < missing.length; index += 100) {
    await db.insert(messages).values(missing.slice(index, index + 100).map(row => ({
      ...row, organizationId, createdAt: iso, updatedAt: iso,
    }))).onDuplicateKeyUpdate({ set: {
      // Entries canceled before an attempt may be scheduled again while still eligible.
      scheduledFor: sql`IF(${messages.state} = 'canceled' AND ${messages.attempts} = 0, VALUES(scheduled_for), ${messages.scheduledFor})`,
      amountCents: sql`IF(${messages.state} = 'canceled' AND ${messages.attempts} = 0, VALUES(amount_cents), ${messages.amountCents})`,
      reason: sql`IF(${messages.state} = 'canceled' AND ${messages.attempts} = 0, '', ${messages.reason})`,
      state: sql`IF(${messages.state} = 'canceled' AND ${messages.attempts} = 0, 'scheduled', ${messages.state})`,
    } });
  }
  for (const row of plan.values()) {
    const old = existing.get(row.eventKey);
    if (old && (old.scheduledFor !== row.scheduledFor || old.amountCents !== row.amountCents)) {
      await db.update(messages).set({ scheduledFor: row.scheduledFor, amountCents: row.amountCents, updatedAt: iso })
        .where(and(eq(messages.id, old.id), eq(messages.organizationId, organizationId), eq(messages.state, 'scheduled'), isNull(messages.requestedBy)));
    }
  }
}

async function attemptedReminder(db: Database, organizationId: number, clientId: number, dueDate: string, day: string, ignoreId?: number) {
  const [scheduled, previous, assisted] = await Promise.all([
    db.select({ id: messages.id }).from(messages).where(and(
      eq(messages.organizationId, organizationId), eq(messages.clientId, clientId), eq(messages.dueDate, dueDate),
      sql`LEFT(${messages.scheduledFor}, 10) = ${day}`, gt(messages.attempts, 0), ignoreId === undefined ? undefined : ne(messages.id, ignoreId),
    )).limit(1),
    db.select({ id: billingNotificationClaims.id }).from(billingNotificationClaims).where(and(
      eq(billingNotificationClaims.organizationId, organizationId), eq(billingNotificationClaims.clientId, clientId),
      eq(billingNotificationClaims.dueDate, dueDate), eq(billingNotificationClaims.sendDate, day),
    )).limit(1),
    db.select({ at: messageLogs.createdAt }).from(messageLogs).where(and(
      eq(messageLogs.organizationId, organizationId), eq(messageLogs.clientId, clientId), eq(messageLogs.status, 'manual_confirmed'),
      gte(messageLogs.createdAt, day + 'T00:00:00.000Z'),
    )),
  ]);
  return scheduled.length > 0 || previous.length > 0
    || assisted.some(log => collectionLocalTime(new Date(log.at)).slice(0, 10) === day);
}

export async function queueManualCollection(user: SessionUser, clientId: number) {
  await requireCollectionSchema();
  return withClientBillingLock(user.organizationId, clientId, async db => {
    const now = new Date();
    const local = collectionLocalTime(now);
    const day = local.slice(0, 10);
    const [context, { authorized }, [charge]] = await Promise.all([
      collectionContext(user.organizationId, db), collectionClient(db, user.organizationId, clientId),
      openCollectionCharges(user.organizationId, day, db, clientId),
    ]);
    if (!authorized) throw new WhatsAppCollectionError('O cliente precisa autorizar estes avisos para o número atual.');
    if (!context.credentials || !context.approved.includes('manual')) throw new WhatsAppCollectionError('Verifique a conexão e o modelo de lembrete manual da Meta.');
    if (!charge) throw new WhatsAppCollectionError('Esta assinatura não tem saldo em aberto para cobrar.');
    if (await attemptedReminder(db, user.organizationId, clientId, charge.dueDate, day)) {
      throw new WhatsAppCollectionError('Já houve uma tentativa de cobrança para este vencimento hoje.');
    }
    const iso = now.toISOString();
    const eventKey = `manual:${clientId}:${charge.dueDate}:${day}`;
    try {
      await db.transaction(async tx => {
        const [existing] = await tx.select({ id: messages.id }).from(messages).where(and(
          eq(messages.organizationId, user.organizationId), eq(messages.eventKey, eventKey),
        )).limit(1);
        if (existing) throw new WhatsAppCollectionError('Já existe um lembrete manual para este vencimento hoje.');
        await tx.insert(messages).values({
          organizationId: user.organizationId, eventKey, kind: 'manual', clientId, dueDate: charge.dueDate,
          amountCents: charge.cents, scheduledFor: local, requestedBy: user.id, createdAt: iso, updatedAt: iso,
        });
        await writeAudit(user, 'whatsapp_collection_manual', 'client', clientId, '', tx);
      });
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === 'ER_DUP_ENTRY') {
        throw new WhatsAppCollectionError('Já existe um lembrete manual para este vencimento hoje.');
      }
      throw error;
    }
    return { queued: true };
  });
}

async function paymentDetails(db: Database, queued: Message) {
  if (!queued.paymentId) return null;
  const [row] = await db.select({ entry: financialTransactions, event: subscriptionEvents, recordedAt: operationalNotifications.createdAt })
    .from(financialTransactions).innerJoin(operationalNotifications, and(
      eq(operationalNotifications.organizationId, queued.organizationId),
      eq(operationalNotifications.eventKey, queued.eventKey), eq(operationalNotifications.kind, 'payment'),
    )).leftJoin(subscriptionEvents, and(
    eq(subscriptionEvents.organizationId, queued.organizationId), eq(subscriptionEvents.clientId, queued.clientId),
    eq(subscriptionEvents.financialTransactionId, financialTransactions.id),
  )).where(and(eq(financialTransactions.organizationId, queued.organizationId), eq(financialTransactions.clientId, queued.clientId),
    eq(financialTransactions.id, queued.paymentId), eq(financialTransactions.type, 'income'))).limit(1);
  if (!row || !isOperationalPayment(row.entry) || row.event?.action === cancelledChargeAction || row.entry.source === financeSources.transferIn) return null;
  const [reversal] = await db.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails)
    .where(and(eq(financeEntryDetails.organizationId, queued.organizationId), eq(financeEntryDetails.reversesId, queued.paymentId))).limit(1);
  return reversal ? null : { cents: ledgerCents(row.entry.amount), newDue: realizedRenewal(row.event), recordedAt: row.recordedAt };
}

async function attempt(queued: Message) {
  return withClientBillingLock(queued.organizationId, queued.clientId, async db => {
    const now = new Date();
    const iso = now.toISOString();
    const local = collectionLocalTime(now);
    const today = local.slice(0, 10);
    const scope = and(eq(messages.id, queued.id), eq(messages.organizationId, queued.organizationId));
    const waiting = and(scope, eq(messages.state, 'scheduled'), lte(messages.scheduledFor, local), lte(messages.nextAttemptAt, iso));
    const [row] = await db.select().from(messages).where(waiting).limit(1);
    if (!row) return 'skipped' as const;
    async function cancel(reason: string) {
      await db.update(messages).set({ state: 'canceled', reason, updatedAt: iso }).where(waiting);
      return 'canceled' as const;
    }
    let kind = row.kind as CollectionKind;
    if (!Object.hasOwn(collectionTemplates, kind)) return cancel('Tipo de cobrança indisponível.');
    const context = await collectionContext(row.organizationId, db);
    if (!context.credentials || context.row?.retryAfterAt && context.row.retryAfterAt > iso) return 'skipped' as const;
    const manual = row.requestedBy !== null;
    const start = context.row?.enabledAt;
    if (!manual && (!context.row?.enabled || !start)) return cancel('Automação desativada.');
    const customer = await collectionClient(db, row.organizationId, row.clientId).catch(error => {
      if (error instanceof WhatsAppCollectionError && error.status === 404) return null;
      throw error;
    });
    const contact = customer?.authorized;
    if (!customer || !contact || !manual && !contact.automatic) return cancel('O contato não tem autorização ativa para este envio.');
    if (manual && contact.consentAt > row.createdAt) return cancel('A autorização mudou após a solicitação.');

    let cents: number;
    let values: string[];
    if (receiptRule(kind)) {
      const payment = await paymentDetails(db, row);
      if (!payment) return cancel('O pagamento não está confirmado no financeiro.');
      if (!context.rules.payment.enabled || Date.parse(payment.recordedAt) < now.getTime() - paymentWindow
        || !start || payment.recordedAt < automaticStart(contact, start)) return cancel('O pagamento saiu da janela de envio ou a regra foi desativada.');
      const desired = paymentSchedule(payment.recordedAt, context.rules.payment.time);
      if (desired !== row.scheduledFor) {
        await db.update(messages).set({ scheduledFor: desired, updatedAt: iso }).where(waiting);
        if (desired > local) return 'skipped' as const;
      }
      kind = payment.newDue ? 'renewal' : 'payment';
      cents = payment.cents;
      values = [customer.client.name, collectionMoney(cents), ...(payment.newDue ? [collectionDate(payment.newDue)] : [])];
    } else {
      const due = row.dueDate;
      if (!due || !isDateKey(due) || row.scheduledFor.slice(0, 10) !== today) return cancel('A data programada para este lembrete passou.');
      if (isReminderKind(kind)) {
        const rule = context.rules[kind];
        const desired = reminderSchedule(due, kind, rule.time);
        if (!rule.enabled || !start || desired < collectionLocalTime(new Date(automaticStart(contact, start)))) {
          return cancel('A regra ou a autorização desta cobrança mudou.');
        }
        if (desired !== row.scheduledFor) {
          await db.update(messages).set({ scheduledFor: desired, updatedAt: iso }).where(waiting);
          return 'skipped' as const;
        }
      }
      if (await attemptedReminder(db, row.organizationId, row.clientId, due, today, row.id)) return cancel('Já houve tentativa para este vencimento hoje.');
      const [charge] = await openCollectionCharges(row.organizationId, today, db, row.clientId);
      if (!charge || charge.dueDate !== due) return cancel('A cobrança foi paga, cancelada ou teve o vencimento alterado.');
      cents = charge.cents;
      values = [customer.client.name, collectionDate(due), collectionMoney(cents)];
    }
    if (!context.approved.includes(kind)) return cancel('O modelo necessário ainda não está aprovado na Meta.');
    const correlationId = randomUUID();
    const attempts = row.attempts + 1;
    const [reserved] = await db.update(messages).set({
      state: 'sending', attempts, correlationId, kind, amountCents: cents, recipient: contact.phone, updatedAt: iso,
      phoneNumberId: context.credentials.phoneNumberId, businessAccountId: context.credentials.businessAccountId,
      templateName: collectionTemplates[kind].name,
    }).where(waiting);
    if (reserved.affectedRows !== 1) return 'skipped' as const;

    const result = await sendOfficialWhatsApp(context.credentials, contact.phone, kind, values, correlationId);
    const finished = new Date().toISOString();
    const locked = and(scope, eq(messages.state, 'sending'), eq(messages.correlationId, correlationId));
    if (result.state === 'accepted') {
      await db.update(messages).set({ state: 'accepted', providerMessageId: result.id, reason: '', updatedAt: finished }).where(locked);
      return 'accepted' as const;
    }
    if (result.state === 'retry') {
      const delay = Math.max(attempts === 1 ? 120 : 300, result.retryAfterSeconds ?? 0);
      const nextAttemptAt = new Date(Date.now() + Math.min(delay, 86_400 * 7) * 1000).toISOString();
      const retry = attempts < maxAttempts;
      await db.transaction(async tx => {
        await tx.update(settings).set({ retryAfterAt: nextAttemptAt }).where(eq(settings.organizationId, row.organizationId));
        await tx.update(messages).set({ state: retry ? 'scheduled' : 'failed', nextAttemptAt, reason: result.reason, updatedAt: finished }).where(locked);
      });
      return retry ? 'retrying' as const : 'failed' as const;
    }
    await db.update(messages).set({ state: result.state, reason: result.reason, updatedAt: finished }).where(locked);
    return result.state;
  });
}

export async function runWhatsAppCollectionsJob() {
  if (!await ensureWhatsAppCollectionSchema() || !await ensureOperationalNotificationSchema()) return { skipped: 'schema' };
  const result = await withWhatsAppCollectionJobLock(async db => {
    const started = Date.now();
    const now = new Date(started);
    const iso = now.toISOString();
    const local = collectionLocalTime(now);
    const totals = { accepted: 0, canceled: 0, failed: 0, uncertain: 0, retrying: 0, skipped: 0 };
    await db.update(messages).set({
      state: 'uncertain', reason: 'Processamento interrompido. Aguardando confirmação do webhook.', updatedAt: iso,
    }).where(and(eq(messages.state, 'sending'), lt(messages.updatedAt, new Date(started - 120_000).toISOString())));
    const tenants = await db.select({ id: settings.organizationId }).from(settings)
      .innerJoin(organizations, and(eq(organizations.id, settings.organizationId), eq(organizations.status, 'active')))
      .where(and(isNotNull(settings.verifiedAt), or(eq(settings.enabled, true),
        sql`EXISTS (SELECT 1 FROM whatsapp_collection_messages q WHERE q.organization_id = ${settings.organizationId} AND q.state = 'scheduled' AND q.requested_by IS NOT NULL)`,
      ))).orderBy(asc(settings.lastJobAt), asc(settings.organizationId)).limit(12);
    let remaining = maximumJobMessages;
    for (const { id } of tenants) {
      if (remaining <= 0 || Date.now() - started >= jobDeadline) break;
      try {
        const context = await collectionContext(id, db);
        await db.update(settings).set({ lastJobAt: iso }).where(eq(settings.organizationId, id));
        if (!context.credentials) continue;
        await synchronizeQueue(db, id, context, now);
        if (context.row?.retryAfterAt && context.row.retryAfterAt > iso) continue;
        const due = await db.select().from(messages).where(and(
          eq(messages.organizationId, id), eq(messages.state, 'scheduled'), lte(messages.scheduledFor, local), lte(messages.nextAttemptAt, iso),
        )).orderBy(asc(messages.scheduledFor), asc(messages.id)).limit(remaining);
        for (const row of due) {
          if (Date.now() - started >= jobDeadline) break;
          try {
            const state = await attempt(row);
            totals[state] += 1;
            if (['accepted', 'failed', 'uncertain', 'retrying'].includes(state)) remaining -= 1;
            if (state === 'retrying') break;
          } catch { totals.failed += 1; remaining -= 1; }
        }
      } catch { totals.failed += 1; }
    }
    return totals;
  });
  return result ?? { skipped: 'running' };
}
