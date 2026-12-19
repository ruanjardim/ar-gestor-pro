import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { getDb, withClientBillingLock } from '@/db';
import {
  auditLogs, clients, clientSubscriptions, financeEntryDetails, financialTransactions,
  operationalNotifications, subscriptionEvents,
} from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import { isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { clientDisplayStatus, type ClientBlockStatus } from '@/lib/client-status';
import { ledgerCents } from '@/lib/enterprise-finance';
import { lockFinanceOrganization, reverseSubscriptionReceipt } from '@/lib/finance-actions';
import type { FinanceTx } from '@/lib/finance-ledger';
import { activeChargeCancellations, activeSubscriptionEvent } from '@/lib/subscription-events';
import { coverageSummary, cycleMonths, regularChargeType, unpaidCycleStatus, type BillingCycle, type RegularCycle, type SubscriptionSettings } from '@/lib/subscription-billing';
import { SubscriptionError } from '@/lib/subscription-planning';
import {
  loadClientBilling, selectClient, subscriptionClientScope, subscriptionRequestHash, validSubscriptionId,
} from '@/lib/subscription-service';

const correctionAction = 'reverse_payment';
const stateActions = ['create', 'initial_payment', 'renew', 'advance', 'cycle', 'due', 'credit', 'relief', 'cycle_relief'];
const paymentSources: Record<string, string> = {
  renew: 'client_payment', advance: 'subscription_advance', initial_payment: 'client_initial_payment', one_off: 'subscription_one_off',
};
const blockStatuses: readonly ClientBlockStatus[] = ['active', 'temporary_blocked', 'permanently_blocked', 'cancelled'];
const conflict = () => new SubscriptionError('A assinatura ou a cobrança foi alterada depois do recebimento. Consulte o histórico antes de estornar.', 409);

function parseState(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* History without a readable state cannot be restored safely. */ }
  throw new SubscriptionError('O histórico desse recebimento está incompleto.', 409);
}

function isBlockStatus(value: unknown): value is ClientBlockStatus {
  return blockStatuses.some(status => status === value);
}

function isDay(value: unknown): value is string {
  return typeof value === 'string' && isDateKey(value);
}

function isTimestamp(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= 35 && Number.isFinite(Date.parse(value)));
}

function originalState(snapshot: Record<string, unknown>) {
  const { dueDate, blockStatus, blockedAt, lastPaidAt, planName, cycle, nextRegularCycle, anchorDay } = snapshot;
  if (!isDay(dueDate) || !isBlockStatus(blockStatus) || !isTimestamp(lastPaidAt)
    || (blockedAt !== undefined && !isTimestamp(blockedAt)) || typeof planName !== 'string' || planName.length > 191
    || typeof cycle !== 'string' || (cycle !== 'custom' && !Object.hasOwn(cycleMonths, cycle))
    || typeof nextRegularCycle !== 'string' || !Object.hasOwn(cycleMonths, nextRegularCycle)
    || typeof anchorDay !== 'number' || !Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) {
    throw new SubscriptionError('Esse recebimento não tem um estado anterior completo para restauração.', 409);
  }
  return { dueDate, blockStatus, blockedAt, lastPaidAt, planName, cycle: cycle as BillingCycle, nextRegularCycle: nextRegularCycle as RegularCycle, anchorDay };
}

function correctedCharges(state: Record<string, unknown>) {
  if (!Array.isArray(state.pending)) throw new SubscriptionError('O histórico das cobranças vinculadas está incompleto.', 409);
  return state.pending.flatMap((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw conflict();
    const row = value as Record<string, unknown>;
    if (row.decision === 'keep') return [];
    const { id, amount, transactionDate, newDate, decision } = row;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof amount !== 'number' || !Number.isFinite(amount)
      || !isDay(transactionDate) || !isDay(newDate) || (decision !== 'move' && decision !== 'cancel')) throw conflict();
    return [{ id, amount, transactionDate, newDate, decision }];
  });
}

async function prepareReversal(tx: FinanceTx, organizationId: number, clientId: number, eventId?: number, lock = false) {
  const client = await selectClient(tx, organizationId, clientId, lock);
  if (!client) throw new SubscriptionError('Cliente não encontrado.', 404);
  const scope = and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId));
  const [latest, previous] = await tx.select().from(subscriptionEvents).where(and(
    scope, inArray(subscriptionEvents.action, stateActions), activeSubscriptionEvent(tx),
  )).orderBy(desc(subscriptionEvents.id)).limit(2);
  const creditState = latest?.action === 'credit' && latest.coverageKind === 'extension' ? parseState(latest.afterState) : null;
  const extra = creditState && previous && (creditState.advanceEventId === previous.id
    || (previous.action === 'initial_payment' && creditState.registrationEventId === previous.id)) ? latest : null;
  const [oneOff] = eventId ? await tx.select().from(subscriptionEvents).where(and(
    scope, eq(subscriptionEvents.id, eventId), eq(subscriptionEvents.action, 'one_off'), activeSubscriptionEvent(tx),
  )).limit(1) : [];
  const event = oneOff ?? (extra ? previous : latest);
  if (!event || (eventId && event.id !== eventId) || !Object.hasOwn(paymentSources, event.action)
    || (!oneOff && event.coverageKind !== 'paid') || !event.financialTransactionId) {
    throw new SubscriptionError('Para estornar nesta tela, o recebimento precisa ser a operação mais recente da assinatura.', 409);
  }
  const after = parseState(event.afterState);
  const snapshot = parseState(event.beforeState);
  const registeredInitial = event.action === 'initial_payment' && Object.keys(snapshot).length === 0;
  const before = originalState(registeredInitial
    ? { ...after, dueDate: event.startsOn, blockStatus: 'active', blockedAt: null, lastPaidAt: null }
    : snapshot);
  if (after.linkedReceipt === true) {
    throw new SubscriptionError('O recebimento foi vinculado a um lançamento existente. Confira a conciliação e o procedimento de devolução na movimentação de origem do Financeiro.', 409);
  }
  const today = saoPauloDateKey();
  const { settings, periods } = await loadClientBilling(tx, organizationId, clientId, today, [event.id, ...(!oneOff && extra ? [extra.id] : [])]);
  if (!settings || (!oneOff && (client.dueDate !== after.dueDate || (!registeredInitial && client.lastPaidAt !== after.lastPaidAt)
    || settings.planName !== after.planName || settings.cycle !== after.cycle || settings.nextRegularCycle !== after.nextRegularCycle
    || settings.anchorDay !== after.anchorDay))) throw conflict();

  const [receipt] = await tx.select({
    id: financialTransactions.id, amount: financialTransactions.amount, date: financialTransactions.transactionDate,
    settledDate: financialTransactions.settledDate, reconciledOn: financeEntryDetails.reconciledOn,
  }).from(financialTransactions).leftJoin(financeEntryDetails, and(
    eq(financeEntryDetails.organizationId, organizationId), eq(financeEntryDetails.transactionId, financialTransactions.id),
  )).where(and(
    eq(financialTransactions.id, event.financialTransactionId), eq(financialTransactions.organizationId, organizationId),
    eq(financialTransactions.clientId, clientId), eq(financialTransactions.type, 'income'), eq(financialTransactions.status, 'realized'),
    eq(financialTransactions.source, paymentSources[event.action]),
  )).limit(1);
  if (!receipt || !Number.isFinite(receipt.amount) || receipt.amount <= 0) throw conflict();
  if (receipt.reconciledOn) throw new SubscriptionError('Recebimento conciliado. Trate a conciliação e, se aplicável, a devolução bancária no Financeiro antes do estorno.', 409);

  const affected = registeredInitial ? [] : correctedCharges(after);
  const charges = affected.length ? await tx.select({
    id: financialTransactions.id, amount: financialTransactions.amount, date: financialTransactions.transactionDate, status: financialTransactions.status,
  }).from(financialTransactions).where(and(
    eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, clientId),
    inArray(financialTransactions.id, affected.map(charge => charge.id)),
  )) : [];
  const cancellations = affected.some(charge => charge.decision === 'cancel')
    ? (await activeChargeCancellations(tx, organizationId, clientId)).filter(charge => charge.requestHash === event.requestHash) : [];
  if (affected.some(charge => {
    const entry = charges.find(row => row.id === charge.id);
    return !entry || entry.status !== 'planned' || entry.date !== charge.newDate || ledgerCents(entry.amount) !== ledgerCents(charge.amount)
      || (charge.decision === 'cancel' && !cancellations.some(row => row.transactionId === charge.id));
  })) throw conflict();

  const restoreBlock = !oneOff && !registeredInitial && ('blockStatus' in after)
    && client.blockStatus === after.blockStatus && (!('blockedAt' in after) || client.blockedAt === after.blockedAt);
  const next = oneOff ? client : { ...client, dueDate: before.dueDate, lastPaidAt: before.lastPaidAt,
    blockStatus: restoreBlock ? before.blockStatus : client.blockStatus };
  const status = clientDisplayStatus({ ...next, coverage: coverageSummary(next, periods, today) });
  const restoredStatus = next.blockStatus === 'cancelled' ? 'Cancelada'
    : next.blockStatus === 'permanently_blocked' || status.isAutomaticBlock ? 'Bloqueio definitivo'
      : next.blockStatus === 'temporary_blocked' ? 'Suspensa' : 'Ativa';
  const chargeDate = oneOff && after.charge && typeof after.charge === 'object'
    && 'dueDate' in after.charge && isDay(after.charge.dueDate) ? after.charge.dueDate : event.startsOn ?? next.dueDate;
  const preview = {
    eventId: event.id, amount: receipt.amount, paidOn: receipt.settledDate ?? receipt.date,
    chargeType: oneOff ? 'one_off' as const : event.action === 'initial_payment' ? 'initial' as const : regularChargeType(before.nextRegularCycle),
    chargeDate,
    currentDueDate: client.dueDate, restoredDueDate: next.dueDate, restoredStatus,
    restoredFinancialStatus: unpaidCycleStatus(oneOff ? chargeDate : next.dueDate, today),
    oneOff: Boolean(oneOff),
    affectedCharges: affected.length,
    token: subscriptionRequestHash({ eventId: event.id, clientId, organizationId, client, receipt, settings, affected, cancellations, today }),
  };
  return { preview, event, before, client, settings, receipt, affected, cancellations, extra: oneOff ? null : extra, restoreBlock };
}

export type SubscriptionReversalPreview = Awaited<ReturnType<typeof prepareReversal>>['preview'];

export async function previewSubscriptionReversal(user: SessionUser, clientId: number, eventId?: number) {
  return getDb().transaction(async tx => (await prepareReversal(tx, user.organizationId, clientId, eventId)).preview);
}

export async function reverseSubscriptionPayment(user: SessionUser, clientId: number, body: Record<string, unknown>) {
  const { organizationId } = user;
  const requestId = typeof body.requestId === 'string' ? body.requestId : '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new SubscriptionError('Atualize a prévia antes de confirmar o estorno.');
  }
  const eventId = validSubscriptionId(body.eventId);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || reason.length > 250) throw new SubscriptionError('Informe o motivo do estorno em até 250 caracteres.');
  const requestHash = subscriptionRequestHash({ action: correctionAction, eventId, reason, token: body.previewToken });
  const clientScope = subscriptionClientScope(organizationId, clientId);
  return withClientBillingLock(organizationId, clientId, locked => locked.transaction(async tx => {
    await lockFinanceOrganization(tx, organizationId);
    const [applied] = await tx.select({ id: subscriptionEvents.id, hash: subscriptionEvents.requestHash }).from(subscriptionEvents)
      .where(and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId),
        eq(subscriptionEvents.requestId, requestId))).limit(1);
    if (applied) {
      if (applied.hash !== requestHash) throw conflict();
      return { ok: true, eventId: applied.id, repeated: true };
    }
    const { preview, event, before, client, settings, receipt, affected, cancellations, extra, restoreBlock } =
      await prepareReversal(tx, organizationId, clientId, eventId, true);
    if (event.id !== eventId || preview.token !== body.previewToken) {
      throw new SubscriptionError('Os dados desse recebimento mudaram. Abra a correção novamente.', 409);
    }
    const financeReversalId = await reverseSubscriptionReceipt(tx, user, receipt.id, reason, requestId);
    const now = new Date().toISOString();
    let blockedAt = before.blockedAt ?? null;
    if (restoreBlock && before.blockStatus !== 'active' && before.blockedAt === undefined) {
      const label = before.blockStatus === 'temporary_blocked' ? 'bloqueio temporário' : 'bloqueio definitivo';
      const [block] = await tx.select({ at: auditLogs.createdAt, detail: auditLogs.details }).from(auditLogs).where(and(
        eq(auditLogs.organizationId, organizationId), eq(auditLogs.entityType, 'client'), eq(auditLogs.entityId, String(clientId)),
        eq(auditLogs.action, 'set_client_block'), lt(auditLogs.createdAt, event.createdAt),
      )).orderBy(desc(auditLogs.id)).limit(1);
      if (block?.detail.endsWith(': ' + label)) blockedAt = block.at;
    }
    const clientValues = { dueDate: preview.restoredDueDate, lastPaidAt: preview.oneOff ? client.lastPaidAt : before.lastPaidAt,
      blockStatus: restoreBlock ? before.blockStatus : client.blockStatus, blockedAt: restoreBlock ? blockedAt : client.blockedAt };
    const subscriptionValues: SubscriptionSettings = {
      planName: before.planName, cycle: before.cycle, nextRegularCycle: before.nextRegularCycle, anchorDay: before.anchorDay,
      revision: settings.revision + 1,
    };
    if (!preview.oneOff) {
      await tx.update(clients).set(clientValues).where(clientScope);
      await tx.update(clientSubscriptions).set(subscriptionValues).where(and(
        eq(clientSubscriptions.organizationId, organizationId), eq(clientSubscriptions.clientId, clientId),
      ));
    }
    for (const charge of affected) {
      if (charge.decision !== 'move') continue;
      await tx.update(financialTransactions).set({ transactionDate: charge.transactionDate }).where(and(
        eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, clientId), eq(financialTransactions.id, charge.id),
      ));
    }
    const audit = { organizationId, clientId, actorId: user.id, reason, createdAt: now, requestHash };
    const [record] = await tx.insert(subscriptionEvents).values({
      ...audit, action: correctionAction, reversesEventId: event.id, financialTransactionId: financeReversalId, requestId,
      beforeState: JSON.stringify({ ...settings, dueDate: client.dueDate, blockStatus: client.blockStatus, blockedAt: client.blockedAt, lastPaidAt: client.lastPaidAt }),
      afterState: JSON.stringify({ ...(preview.oneOff ? settings : subscriptionValues), ...clientValues, originalReceiptId: receipt.id, restoredCharges: affected }),
    }).$returningId();
    const related = [
      ...cancellations.map(charge => ({ action: 'restore_charge', reversesEventId: charge.eventId })),
      ...(extra ? [{ action: 'reverse_credit', reversesEventId: extra.id }] : []),
    ];
    if (related.length) await tx.insert(subscriptionEvents).values(related.map(row => ({
      ...audit, ...row, requestId: randomUUID(), beforeState: '{}', afterState: JSON.stringify({ correctionEventId: record.id }),
    })));
    await tx.update(operationalNotifications).set({ expiresAt: now }).where(and(
      eq(operationalNotifications.organizationId, organizationId), eq(operationalNotifications.eventKey, 'payment:' + receipt.id),
    ));
    await writeAudit(user, 'subscription_reverse_payment', 'client', clientId,
      `Recebimento #${receipt.id} estornado. Vencimento ${client.dueDate} → ${preview.restoredDueDate}. ${reason}`, tx, { transactionId: financeReversalId });
    return { ok: true, eventId: record.id, repeated: false };
  }));
}
