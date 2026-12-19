import { createHash, randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, notExists, notInArray, or } from 'drizzle-orm';
import { ClientBillingLockTimeoutError, ensureEnterpriseFinanceSchema, ensureFinancialPlanningSchema, ensureSubscriptionBillingSchema, getDb, withClientBillingLock, type Database } from '@/db';
import { clients, clientSubscriptions, financeEntryDetails, financialTransactions, subscriptionEvents, users } from '@/db/schema';
import { writeAudit, type SessionUser } from '@/lib/auth';
import { addDaysToDateKey, dateKeyDifference, isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { appLicenseLedgerSources, financeSources } from '@/lib/enterprise-finance';
import { lockFinanceOrganization } from '@/lib/finance-actions';
import { queueOperationalPayment } from '@/lib/operational-payment-outbox';
import {
  coverageBoundaries, coverageSummary, currentCoverage, cycleCharge, isSubscriptionCharge, legacyReliefActive, legacySubscription,
  regularChargeType, subscriptionChargeLabels, unpaidCycleStatus,
  type BillingCycle, type Coverage, type RegularCycle, type SubscriptionSettings,
} from '@/lib/subscription-billing';
import { planBillingOperation, SubscriptionError, type BillingProposal, type planClientRegistration } from '@/lib/subscription-planning';
import { activeChargeCancellations, activeSubscriptionEvent, cancelledChargeAction, subscriptionReversal } from '@/lib/subscription-events';

export { cancelledChargeAction } from '@/lib/subscription-events';

type BillingReader = Pick<Database, 'select'>;
type BillingWriter = Pick<Database, 'insert'>;
type ClientRow = NonNullable<Awaited<ReturnType<typeof selectClient>>>;
type TransactionRow = typeof financialTransactions.$inferSelect;
type EventRow = typeof subscriptionEvents.$inferSelect;
type ChargeResolution = 'keep' | 'cancel' | 'move';
const recordedPaymentActions = ['advance', 'renew', 'initial_payment'];
const linkedPaymentActions = [...recordedPaymentActions, 'one_off'];
const excludedIncomeSources = [...appLicenseLedgerSources, financeSources.reversal];

export function canManageSubscriptions(user: Pick<SessionUser, 'role' | 'platformAdmin' | 'financeAccess'>) {
  return user.role === 'master' || user.platformAdmin || user.financeAccess;
}

export function requireSubscriptionPermission(user: SessionUser) {
  if (!canManageSubscriptions(user)) throw new SubscriptionError('Você não tem permissão para gerenciar assinaturas.', 403);
}

export async function requireSubscriptionSchema() {
  if (!await ensureFinancialPlanningSchema() || !await ensureSubscriptionBillingSchema() || !await ensureEnterpriseFinanceSchema()) {
    throw new SubscriptionError('Assinaturas temporariamente indisponíveis. Nenhuma alteração foi registrada.', 503);
  }
}

export const subscriptionClientScope = (organizationId: number, clientId: number) =>
  and(eq(clients.organizationId, organizationId), eq(clients.id, clientId));

export async function selectClient(db: BillingReader, organizationId: number, clientId: number, lock = false) {
  const query = db.select({
    id: clients.id, name: clients.name, amount: clients.amount, dueDate: clients.dueDate,
    blockStatus: clients.blockStatus, blockedAt: clients.blockedAt, lastPaidAt: clients.lastPaidAt,
    billingStatus: clients.billingStatus, billingReason: clients.billingReason,
    billingStartedAt: clients.billingStartedAt, billingEndsAt: clients.billingEndsAt,
  }).from(clients).where(subscriptionClientScope(organizationId, clientId)).limit(1);
  const [client] = await (lock ? query.for('update') : query);
  return client ?? null;
}

export function toSettings(value: typeof clientSubscriptions.$inferSelect): SubscriptionSettings {
  return {
    planName: value.planName, cycle: value.cycle as BillingCycle, nextRegularCycle: value.nextRegularCycle as RegularCycle,
    anchorDay: value.anchorDay, revision: value.revision,
  };
}

function toCoverage(row: Pick<EventRow, 'startsOn' | 'endsBefore' | 'coverageKind' | 'action' | 'financialTransactionId'>): Coverage | null {
  return row.startsOn && row.endsBefore && row.coverageKind
    ? { startsOn: row.startsOn, endsBefore: row.endsBefore, kind: row.coverageKind as Coverage['kind'],
      advance: row.action === 'advance' && row.financialTransactionId !== null } : null;
}

const coverageColumns = {
  startsOn: subscriptionEvents.startsOn, endsBefore: subscriptionEvents.endsBefore, coverageKind: subscriptionEvents.coverageKind,
  action: subscriptionEvents.action, financialTransactionId: subscriptionEvents.financialTransactionId,
};

export async function loadOrganizationBilling(organizationId: number, fromDate: string, db: BillingReader = getDb()) {
  const [subscriptions, coveredPeriods] = await Promise.all([
    db.select().from(clientSubscriptions).where(eq(clientSubscriptions.organizationId, organizationId)),
    db.select({ clientId: subscriptionEvents.clientId, ...coverageColumns }).from(subscriptionEvents)
      .where(and(eq(subscriptionEvents.organizationId, organizationId), gte(subscriptionEvents.endsBefore, fromDate), activeSubscriptionEvent(db)))
      .orderBy(asc(subscriptionEvents.startsOn)),
  ]);
  const periods = new Map<number, Coverage[]>();
  for (const row of coveredPeriods) {
    const coverage = toCoverage(row);
    if (!coverage) continue;
    const list = periods.get(row.clientId) ?? [];
    list.push(coverage);
    periods.set(row.clientId, list);
  }
  return { settings: new Map(subscriptions.map(row => [row.clientId, toSettings(row)])), periods };
}

export async function loadClientBilling(db: BillingReader, organizationId: number, clientId: number, fromDate?: string, excludedEvents: number[] = []) {
  const [subscription] = await db.select().from(clientSubscriptions).where(and(
    eq(clientSubscriptions.organizationId, organizationId), eq(clientSubscriptions.clientId, clientId),
  )).limit(1);
  if (!subscription) return { settings: null, periods: [] as Coverage[] };
  const rows = await db.select(coverageColumns).from(subscriptionEvents).where(and(
    eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId),
    fromDate ? gte(subscriptionEvents.endsBefore, fromDate) : isNotNull(subscriptionEvents.endsBefore),
    activeSubscriptionEvent(db), excludedEvents.length ? notInArray(subscriptionEvents.id, excludedEvents) : undefined,
  )).orderBy(asc(subscriptionEvents.startsOn));
  return {
    settings: toSettings(subscription),
    periods: rows.map(toCoverage).filter((coverage): coverage is Coverage => coverage !== null),
  };
}

function displayData(client: ClientRow, settings: SubscriptionSettings, periods: Coverage[], today: string) {
  return {
    clientId: client.id, name: client.name, dueDate: client.dueDate, monthlyAmount: client.amount,
    cycleAmount: cycleCharge(client.amount, settings), lastPaidAt: client.lastPaidAt,
    blockStatus: client.blockStatus, blockedAt: client.blockedAt, billingStatus: client.billingStatus, billingEndsAt: client.billingEndsAt,
    advanceStartsOn: coverageBoundaries(client, periods, today).appendAt,
    ...settings, ...coverageSummary(client, periods, today),
  };
}

function recordedReceipt(afterState: string | null) {
  if (!afterState) return null;
  try {
    const entry = JSON.parse(afterState) as { receipt?: { paidOn?: string; months?: number } };
    const receipt = entry.receipt;
    if (!receipt || typeof receipt.paidOn !== 'string' || !isDateKey(receipt.paidOn)) return null;
    return { paidOn: receipt.paidOn, months: Number.isInteger(receipt.months) && Number(receipt.months) > 0 ? receipt.months ?? null : null };
  } catch {
    return null;
  }
}

async function isFirstCycle(db: BillingReader, organizationId: number, client: ClientRow) {
  if (client.lastPaidAt) return false;
  const [registration] = await db.select({ id: subscriptionEvents.id }).from(subscriptionEvents).where(and(
    eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, client.id),
    inArray(subscriptionEvents.action, ['create', 'initial_payment']),
  )).limit(1);
  if (!registration) return false;
  const [prior] = await db.select({ id: subscriptionEvents.id }).from(subscriptionEvents).where(and(
    eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, client.id),
    inArray(subscriptionEvents.action, [...recordedPaymentActions, 'cycle_relief']), activeSubscriptionEvent(db),
  )).limit(1);
  return !prior;
}

function receiptNotReversed(db: BillingReader) {
  return notExists(db.select({ id: financeEntryDetails.transactionId }).from(financeEntryDetails).where(and(
    eq(financeEntryDetails.organizationId, financialTransactions.organizationId),
    eq(financeEntryDetails.reversesId, financialTransactions.id),
  )));
}

async function subscriptionPaymentSummary(db: BillingReader, organizationId: number, clientId: number, today: string) {
  const rows = await db.select({
    id: financialTransactions.id, amount: financialTransactions.amount, settledDate: financialTransactions.settledDate,
    transactionDate: financialTransactions.transactionDate, afterState: subscriptionEvents.afterState, ...coverageColumns,
  }).from(financialTransactions).leftJoin(subscriptionEvents, and(
    eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId),
    eq(subscriptionEvents.financialTransactionId, financialTransactions.id), inArray(subscriptionEvents.action, recordedPaymentActions),
  )).where(and(
    eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, clientId),
    eq(financialTransactions.type, 'income'), eq(financialTransactions.status, 'realized'),
    notInArray(financialTransactions.source, excludedIncomeSources), receiptNotReversed(db),
    or(inArray(financialTransactions.source, ['client_initial_payment', 'client_payment', 'subscription_advance']),
      isNotNull(subscriptionEvents.id)),
  ));
  const payments = rows.map(row => {
    const bookedOn = row.settledDate || row.transactionDate;
    const recorded = recordedReceipt(row.afterState);
    return { ...row, paidOn: recorded?.paidOn ?? bookedOn, bookedOn, months: recorded?.months ?? null };
  }).sort((first, second) => second.paidOn.localeCompare(first.paidOn) || second.id - first.id);
  const last = payments[0];
  const advances = payments.flatMap(payment => payment.action === 'advance' && payment.coverageKind === 'paid'
    && payment.startsOn && payment.endsBefore && payment.endsBefore > today ? [{
      amount: payment.amount, paidOn: payment.paidOn, months: payment.months,
      startsOn: payment.startsOn, paidUntil: addDaysToDateKey(payment.endsBefore, -1),
    }] : []);
  const activeAdvance = advances.find(payment => payment.startsOn <= today) ?? null;
  const upcomingAdvance = advances.filter(payment => payment.startsOn > today)
    .sort((first, second) => first.startsOn.localeCompare(second.startsOn)).at(0) ?? null;
  return {
    lastPayment: last ? { amount: last.amount, paidOn: last.paidOn } : null,
    activeAdvance, upcomingAdvance,
  };
}

export async function subscriptionDetails(organizationId: number, clientId: number, limit: number, beforeId?: number, beforeReceiptId?: number) {
  return getDb().transaction(async db => {
    const client = await selectClient(db, organizationId, clientId);
    if (!client) throw new SubscriptionError('Cliente não encontrado.', 404);
    const today = saoPauloDateKey();
    const { settings, periods } = await loadClientBilling(db, organizationId, clientId, today);
    const [events, transactions, [credits], payments, cancellations, firstCycle] = await Promise.all([
      db.select({
        id: subscriptionEvents.id, action: subscriptionEvents.action, reason: subscriptionEvents.reason, actorName: users.name,
        startsOn: subscriptionEvents.startsOn, endsBefore: subscriptionEvents.endsBefore, coverageKind: subscriptionEvents.coverageKind,
        beforeState: subscriptionEvents.beforeState, afterState: subscriptionEvents.afterState, createdAt: subscriptionEvents.createdAt,
        financialTransactionId: subscriptionEvents.financialTransactionId, reversalId: subscriptionReversal.id,
      }).from(subscriptionEvents).leftJoin(users, and(eq(users.id, subscriptionEvents.actorId), eq(users.organizationId, organizationId)))
        .leftJoin(subscriptionReversal, and(eq(subscriptionReversal.reversesEventId, subscriptionEvents.id),
          eq(subscriptionReversal.organizationId, organizationId), eq(subscriptionReversal.clientId, clientId)))
        .where(and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId),
          beforeId ? lt(subscriptionEvents.id, beforeId) : undefined))
        .orderBy(desc(subscriptionEvents.id)).limit(limit + 1),
      db.select({
        id: financialTransactions.id, description: financialTransactions.description, amount: financialTransactions.amount,
        status: financialTransactions.status, transactionDate: financialTransactions.transactionDate,
        settledDate: financialTransactions.settledDate, source: financialTransactions.source,
        reversal: financeEntryDetails.transactionId,
      }).from(financialTransactions).leftJoin(financeEntryDetails, and(
        eq(financeEntryDetails.organizationId, organizationId), eq(financeEntryDetails.reversesId, financialTransactions.id),
      )).where(and(
        eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, clientId),
        eq(financialTransactions.type, 'income'), notInArray(financialTransactions.source, appLicenseLedgerSources),
        beforeReceiptId ? lt(financialTransactions.id, beforeReceiptId) : undefined,
      )).orderBy(desc(financialTransactions.id)).limit(limit + 1),
      db.select({ total: count() }).from(subscriptionEvents).where(and(
        eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId), inArray(subscriptionEvents.action, ['credit', 'cycle_relief']),
        activeSubscriptionEvent(db),
      )),
      subscriptionPaymentSummary(db, organizationId, clientId, today),
      activeChargeCancellations(db, organizationId, clientId),
      isFirstCycle(db, organizationId, client),
    ]);
    const cancelled = new Set(cancellations.map(charge => charge.transactionId));
    const schedule = settings ?? legacySubscription(client.dueDate);
    const openCharge = {
      type: firstCycle ? 'initial' as const : regularChargeType(schedule.nextRegularCycle),
      dueDate: client.dueDate,
      status: legacyReliefActive(client, today) ? client.billingStatus === 'exempt' ? 'exempt' as const : 'courtesy' as const
        : unpaidCycleStatus(client.dueDate, today),
    };
    return {
      ...displayData(client, schedule, periods, today),
      openCharge,
      today,
      ...payments,
      grantedCredits: credits.total,
      events: events.slice(0, limit).map(event => ({
        ...event, beforeState: JSON.parse(event.beforeState) as unknown, afterState: JSON.parse(event.afterState) as unknown,
      })),
      receipts: transactions.slice(0, limit).map(({ reversal, source, ...row }) => ({
        ...row, status: reversal ? 'reversed' : source === financeSources.reversal ? 'reversal' : cancelled.has(row.id) ? 'cancelled' : row.status,
      })),
      nextEvent: events.length > limit ? events[limit - 1].id : null,
      nextReceipt: transactions.length > limit ? transactions[limit - 1].id : null,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export const subscriptionRequestHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value, (_key, item: unknown) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const record = item as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
})).digest('hex');

async function insertSubscriptionReceipt(db: BillingWriter, user: SessionUser, client: Pick<ClientRow, 'id' | 'name'>,
  proposal: BillingProposal, now: string, initialReceipt = false) {
  if (!proposal.receipt) return null;
  const { amount, paidOn } = proposal.receipt;
  const advance = proposal.action === 'advance' && !initialReceipt;
  const oneOff = proposal.charge?.type === 'one_off';
  const description = proposal.charge ? subscriptionChargeLabels[proposal.charge.type]
    : initialReceipt ? 'Primeiro recebimento' : advance ? 'Pagamento antecipado' : 'Recebimento';
  const [entry] = await db.insert(financialTransactions).values({
    organizationId: user.organizationId, clientId: client.id, createdBy: user.id, type: 'income',
    category: oneOff ? 'Pagamento avulso' : advance ? 'Assinatura antecipada' : 'Mensalidade de cliente',
    description: `${description} de ${client.name}`.slice(0, 300),
    amount, transactionDate: paidOn, settledDate: paidOn, status: 'realized',
    source: oneOff ? 'subscription_one_off' : initialReceipt ? 'client_initial_payment' : advance ? 'subscription_advance' : 'client_payment', createdAt: now,
  }).$returningId();
  await queueOperationalPayment(db, user.organizationId, entry.id, now);
  return entry.id;
}

async function insertCoverageCredit(db: BillingWriter, user: SessionUser, clientId: number, coverage: Coverage,
  entry: { reason: string; requestHash: string; createdAt: string; beforeState: unknown; afterState: unknown }) {
  await db.insert(subscriptionEvents).values({
    organizationId: user.organizationId, clientId, actorId: user.id, action: 'credit', reason: entry.reason,
    startsOn: coverage.startsOn, endsBefore: coverage.endsBefore, coverageKind: coverage.kind,
    requestId: randomUUID(), requestHash: entry.requestHash, createdAt: entry.createdAt,
    beforeState: JSON.stringify(entry.beforeState), afterState: JSON.stringify(entry.afterState),
  });
}

export async function recordClientRegistration(db: BillingWriter, user: SessionUser, client: Pick<ClientRow, 'id' | 'name'>,
  billing: ReturnType<typeof planClientRegistration>, request: { requestId: string; requestHash: string }, now: string) {
  const { advance, credit, settings, dueDate, initialReceipt } = billing;
  const transactionId = advance ? await insertSubscriptionReceipt(db, user, client, advance, now, initialReceipt) : null;
  await db.insert(clientSubscriptions).values({ clientId: client.id, organizationId: user.organizationId, ...settings });
  const [event] = await db.insert(subscriptionEvents).values({
    organizationId: user.organizationId, clientId: client.id, actorId: user.id,
    action: initialReceipt ? 'initial_payment' : advance ? 'advance' : 'create',
    reason: advance?.reason || 'Configuração inicial no cadastro do cliente',
    startsOn: advance?.coverage?.startsOn, endsBefore: advance?.coverage?.endsBefore, coverageKind: advance?.coverage?.kind,
    financialTransactionId: transactionId, ...request, createdAt: now, beforeState: '{}',
    afterState: JSON.stringify({ ...settings, dueDate, receipt: advance?.receipt,
      advancePrice: advance?.advancePrice, dateAdjustment: advance?.dateAdjustment }),
  }).$returningId();
  if (advance?.accessExtension) {
    await insertCoverageCredit(db, user, client.id, advance.accessExtension, {
      reason: advance.reason || 'Extensão de acesso no cadastro inicial', requestHash: request.requestHash, createdAt: now,
      beforeState: { paidUntil: advance.dateAdjustment?.calculatedAccessUntil },
      afterState: { coverage: advance.accessExtension, registrationEventId: event.id },
    });
  }
  if (credit?.coverage) {
    await insertCoverageCredit(db, user, client.id, credit.coverage, {
      reason: credit.reason, requestHash: request.requestHash, createdAt: now,
      beforeState: { dueDate: credit.previousDueDate },
      afterState: { coverage: credit.coverage, dueDate, registrationEventId: event.id },
    });
  }
}

export type PendingCharge = Pick<TransactionRow, 'id' | 'description' | 'amount' | 'transactionDate'>;
export type BillingPreview = {
  token: string;
  proposal: BillingProposal;
  current: ReturnType<typeof displayData>;
  pending: (PendingCharge & { coveredByPayment: boolean })[];
  matchingReceipts: PendingCharge[];
  alreadyRecordedReceipts: PendingCharge[];
  nextCycleAmount: number;
};

function presentTransaction(row: TransactionRow): PendingCharge {
  return { id: row.id, amount: row.amount, description: row.description, transactionDate: row.settledDate || row.transactionDate };
}

function wouldAffect(row: TransactionRow, proposal: BillingProposal) {
  const { coverage, accessExtension, previousDueDate, nextDueDate } = proposal;
  return !!(coverage && row.transactionDate >= coverage.startsOn && row.transactionDate < (accessExtension?.endsBefore ?? coverage.endsBefore))
    || (nextDueDate !== previousDueDate && row.transactionDate === previousDueDate);
}

async function loadPreview(db: BillingReader, organizationId: number, client: ClientRow, body: Record<string, unknown>, today: string, lock: boolean) {
  const { settings: existing, periods } = await loadClientBilling(db, organizationId, client.id);
  const settings = existing ?? legacySubscription(client.dueDate);
  const firstCycle = body.action === 'financial' && await isFirstCycle(db, organizationId, client);
  const proposal = planBillingOperation(client, settings, periods, today, body, firstCycle);
  if (proposal.charge?.type === 'one_off' && body.previousChargeId != null) {
    const previousChargeId = validSubscriptionId(body.previousChargeId);
    const history = await db.select({ id: subscriptionEvents.id, state: subscriptionEvents.afterState, reversed: subscriptionReversal.id })
      .from(subscriptionEvents).leftJoin(subscriptionReversal, and(eq(subscriptionReversal.reversesEventId, subscriptionEvents.id),
        eq(subscriptionReversal.organizationId, organizationId), eq(subscriptionReversal.clientId, client.id)))
      .where(and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, client.id),
        eq(subscriptionEvents.action, 'one_off')));
    const previous = history.find(event => event.id === previousChargeId && event.reversed);
    const payload = (state: string) => JSON.parse(state) as { charge?: BillingProposal['charge'] };
    if (!previous || payload(previous.state).charge?.dueDate !== proposal.charge.dueDate
      || history.some(event => payload(event.state).charge?.previousChargeId === previousChargeId)) {
      throw new SubscriptionError('A cobrança avulsa mudou. Abra novamente a assinatura.', 409);
    }
    proposal.charge.previousChargeId = previousChargeId;
  }
  const query = db.select().from(financialTransactions).where(and(
    eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, client.id),
    eq(financialTransactions.type, 'income'), notInArray(financialTransactions.source, excludedIncomeSources), receiptNotReversed(db),
  )).orderBy(asc(financialTransactions.id));
  const rows = await (lock ? query.for('update') : query);
  const linked = await db.select({ id: subscriptionEvents.financialTransactionId, action: subscriptionEvents.action,
    afterState: subscriptionEvents.afterState }).from(subscriptionEvents)
    .where(and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, client.id),
      isNotNull(subscriptionEvents.financialTransactionId)));
  const cancelled = new Set((await activeChargeCancellations(db, organizationId, client.id)).map(row => row.transactionId));
  const transactions = rows.filter(row => !cancelled.has(row.id));
  const coverageAfterConfirmation = proposal.coverage ? [...periods, proposal.coverage] : periods;
  const pending = transactions.filter(row => row.status === 'planned' && wouldAffect(row, proposal)).map(row => ({
    ...presentTransaction(row),
    coveredByPayment: isSubscriptionCharge(row) && (proposal.charge && proposal.coverage
      ? Boolean(currentCoverage(coverageAfterConfirmation, row.transactionDate)) : currentCoverage(coverageAfterConfirmation, row.transactionDate)?.kind === 'paid'),
  }));
  const { receipt } = proposal;
  let matchingReceipts: PendingCharge[] = [];
  let alreadyRecordedReceipts: PendingCharge[] = [];
  if ((proposal.action === 'advance' || proposal.action === 'financial') && receipt) {
    const links = new Map(linked.map(row => [row.id, row]));
    const receivedCents = Math.round(receipt.amount * 100);
    const sameAmount = transactions.filter(row => row.status === 'realized' && Math.round(row.amount * 100) === receivedCents);
    // Compare the booking and reported payment dates because a receipt can be booked the day before or after.
    const nearby = (day: string) => Math.abs(dateKeyDifference(day, receipt.paidOn)) <= 1;
    const daysFromPayment = (row: PendingCharge) => Math.abs(dateKeyDifference(row.transactionDate, receipt.paidOn));
    matchingReceipts = sameAmount.filter(row => !links.has(row.id)
      && (proposal.charge?.type !== 'one_off' || !isSubscriptionCharge(row))).map(presentTransaction)
      .filter(row => nearby(row.transactionDate))
      .sort((first, second) => daysFromPayment(first) - daysFromPayment(second) || second.id - first.id);
    alreadyRecordedReceipts = sameAmount.filter(row => {
      const link = links.get(row.id);
      return link && linkedPaymentActions.includes(link.action)
        && (nearby(row.settledDate || row.transactionDate) || nearby(recordedReceipt(link.afterState)?.paidOn ?? ''));
    }).map(presentTransaction);
  }
  const current = displayData(client, settings, periods, today);
  const preview: BillingPreview = {
    token: subscriptionRequestHash({ organizationId, client, settings, periods, proposal, pending, matchingReceipts, alreadyRecordedReceipts, today }),
    proposal, current, pending, matchingReceipts, alreadyRecordedReceipts, nextCycleAmount: cycleCharge(client.amount, proposal.settings),
  };
  return { preview, transactions };
}

export async function previewSubscription(user: SessionUser, clientId: number, body: Record<string, unknown>) {
  return getDb().transaction(async tx => {
    const client = await selectClient(tx, user.organizationId, clientId);
    if (!client) throw new SubscriptionError('Cliente não encontrado.', 404);
    const { preview } = await loadPreview(tx, user.organizationId, client, body, saoPauloDateKey(), false);
    return preview;
  });
}

function chargeDecisions(value: unknown, pending: BillingPreview['pending']) {
  if (value == null && !pending.length) return new Map<number, ChargeResolution>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SubscriptionError('Revise as cobranças pendentes antes de confirmar.', 409);
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== pending.length) throw new SubscriptionError('Revise todas as cobranças pendentes antes de confirmar.', 409);
  return new Map(pending.map(row => {
    const decision = input[row.id];
    if (decision !== 'keep' && decision !== 'cancel' && decision !== 'move') {
      throw new SubscriptionError('Escolha o que fazer com cada cobrança pendente.', 409);
    }
    if (decision === 'keep' && row.coveredByPayment) {
      throw new SubscriptionError('Cancele ou reagende a mensalidade de um período já coberto pelo pagamento.', 409);
    }
    return [row.id, decision];
  }));
}

const transactionScope = (organizationId: number, clientId: number, transactionId: number) => and(
  eq(financialTransactions.organizationId, organizationId), eq(financialTransactions.clientId, clientId),
  eq(financialTransactions.id, transactionId),
);

export async function commitSubscription(user: SessionUser, clientId: number, body: Record<string, unknown>) {
  const { organizationId } = user;
  const requestId = typeof body.requestId === 'string' ? body.requestId : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new SubscriptionError('Identificador de confirmação inválido. Gere uma nova prévia.');
  }
  const requestHash = subscriptionRequestHash(body);
  return withClientBillingLock(organizationId, clientId, db => db.transaction(async tx => {
    if (body.action === 'financial') await lockFinanceOrganization(tx, organizationId);
    const client = await selectClient(tx, organizationId, clientId, true);
    if (!client) throw new SubscriptionError('Cliente não encontrado.', 404);
    const [alreadyApplied] = await tx.select({ id: subscriptionEvents.id, hash: subscriptionEvents.requestHash }).from(subscriptionEvents)
      .where(and(eq(subscriptionEvents.organizationId, organizationId), eq(subscriptionEvents.clientId, clientId),
        eq(subscriptionEvents.requestId, requestId))).limit(1);
    if (alreadyApplied) {
      if (alreadyApplied.hash !== requestHash) throw new SubscriptionError('Esta confirmação já foi utilizada com outros dados.', 409);
      return { ok: true, eventId: alreadyApplied.id, repeated: true };
    }
    const today = saoPauloDateKey();
    const { preview, transactions } = await loadPreview(tx, organizationId, client, body, today, true);
    const { pending, proposal } = preview;
    if (body.previewToken !== preview.token) throw new SubscriptionError('Os dados mudaram. Gere uma nova prévia para confirmar a operação.', 409);
    const decisions = chargeDecisions(body.chargeDecisions, pending);
    const movedCount = [...decisions.values()].filter(decision => decision === 'move').length;
    if (movedCount > 1 || (movedCount && transactions.some(row => row.status === 'planned'
      && row.transactionDate === proposal.nextDueDate && decisions.get(row.id) !== 'cancel' && decisions.get(row.id) !== 'move'))) {
      throw new SubscriptionError('Já existe uma cobrança planejada no novo vencimento. Revise a escolha para evitar duplicidade.', 409);
    }
    if (movedCount && proposal.nextDueDate === client.dueDate && !proposal.coverage) {
      throw new SubscriptionError('Escolha um vencimento diferente para reagendar.');
    }
    const existingReceiptId = body.existingReceiptId == null || body.existingReceiptId === '' ? null : Number(body.existingReceiptId);
    const existingReceipt = preview.matchingReceipts.find(receipt => receipt.id === existingReceiptId);
    if (existingReceiptId !== null && !existingReceipt) {
      throw new SubscriptionError('O recebimento selecionado não está disponível para vínculo.', 409);
    }
    if (preview.alreadyRecordedReceipts.length && !existingReceipt) {
      throw new SubscriptionError('Já existe um pagamento vinculado com este valor em uma data próxima. Para registrar outro, vincule um recebimento distinto do Financeiro.', 409);
    }
    if (preview.matchingReceipts.length && !existingReceipt && body.confirmNewReceipt !== true) {
      throw new SubscriptionError('Confirme se este pagamento já foi lançado no Financeiro antes de gravar.', 409);
    }

    const now = new Date().toISOString();
    const { charge, operation } = proposal;
    const initialPayment = charge?.type === 'initial' && charge.status === 'paid';
    const transactionId = existingReceipt?.id ?? await insertSubscriptionReceipt(tx, user, client, proposal, now, initialPayment);
    for (const [transaction, decision] of decisions) {
      if (decision === 'keep') continue;
      if (decision === 'cancel') {
        const before = pending.find(row => row.id === transaction);
        await tx.insert(subscriptionEvents).values({
          organizationId, clientId, actorId: user.id, action: cancelledChargeAction, reason: proposal.reason,
          chargeTransactionId: transaction, requestId: randomUUID(), requestHash, createdAt: now,
          beforeState: JSON.stringify({ ...before, status: 'planned' }),
          afterState: JSON.stringify({ ...before, status: 'cancelled' }),
        });
      } else {
        await tx.update(financialTransactions).set({ transactionDate: proposal.nextDueDate })
          .where(transactionScope(organizationId, clientId, transaction));
      }
    }

    const lastPaidAt = proposal.receipt && charge?.type !== 'one_off'
      ? (proposal.receipt.paidOn === today ? now : `${proposal.receipt.paidOn}T15:00:00.000Z`) : null;
    const { coverage, accessExtension, dateAdjustment } = proposal;
    const reactivate = !charge && client.blockStatus !== 'cancelled' && (proposal.action === 'renew'
      || !!(coverage && coverage.startsOn <= today && today < (accessExtension?.endsBefore ?? coverage.endsBefore)));
    const clientChanges = {
      dueDate: proposal.nextDueDate,
      ...(lastPaidAt && (!client.lastPaidAt || lastPaidAt > client.lastPaidAt) ? { lastPaidAt } : {}),
      ...(operation ? { blockStatus: operation, blockedAt: operation === 'active' ? null : now }
        : reactivate ? { blockStatus: 'active', blockedAt: null } : {}),
    };
    await tx.update(clients).set(clientChanges).where(subscriptionClientScope(organizationId, clientId));
    await tx.insert(clientSubscriptions).values({ clientId, organizationId, ...proposal.settings })
      .onDuplicateKeyUpdate({ set: proposal.settings });
    const eventAction = !charge ? proposal.action : charge.type === 'one_off' ? 'one_off'
      : charge.status !== 'paid' ? 'cycle_relief' : initialPayment ? 'initial_payment' : 'renew';
    const [event] = await tx.insert(subscriptionEvents).values({
      organizationId, clientId, actorId: user.id, action: eventAction, reason: proposal.reason,
      startsOn: coverage?.startsOn, endsBefore: coverage?.endsBefore, coverageKind: coverage?.kind,
      financialTransactionId: transactionId, requestId, requestHash, createdAt: now,
      beforeState: JSON.stringify({
        ...preview.current, pending, ...(proposal.action === 'advance' ? { reviewedReceiptIds: preview.matchingReceipts.map(row => row.id) } : {}),
      }),
      afterState: JSON.stringify({
        ...proposal.settings, ...clientChanges, lastPaidAt: clientChanges.lastPaidAt ?? client.lastPaidAt,
        receipt: proposal.receipt && { ...proposal.receipt, bookedOn: existingReceipt?.transactionDate ?? proposal.receipt.paidOn },
        ...(charge ? { charge } : {}),
        linkedReceipt: Boolean(existingReceipt),
        ...(proposal.advancePrice ? { advancePrice: proposal.advancePrice } : {}),
        ...(dateAdjustment ? { dateAdjustment } : {}),
        pending: pending.map(row => ({ ...row, decision: decisions.get(row.id),
          newDate: decisions.get(row.id) === 'move' ? proposal.nextDueDate : row.transactionDate })),
      }),
    }).$returningId();
    if (accessExtension) {
      await insertCoverageCredit(tx, user, clientId, accessExtension, {
        reason: proposal.reason || 'Extensão de acesso na personalização do pagamento antecipado',
        requestHash, createdAt: now,
        beforeState: { paidUntil: dateAdjustment?.calculatedAccessUntil },
        afterState: { coverage: accessExtension, advanceEventId: event.id },
      });
    }
    await writeAudit(user, `subscription_${eventAction}`, 'client', clientId,
      `Vencimento ${client.dueDate} → ${proposal.nextDueDate}. ${proposal.reason}`, tx, { notify: !transactionId || Boolean(existingReceipt) });
    return { ok: true, eventId: event.id, repeated: false };
  }));
}

export function subscriptionErrorResponse(error: unknown) {
  if (error instanceof SubscriptionError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof ClientBillingLockTimeoutError) return Response.json({ error: error.message }, { status: 409 });
  return null;
}

export function validSubscriptionId(value: unknown) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) throw new SubscriptionError('Assinatura inválida.');
  return id;
}
