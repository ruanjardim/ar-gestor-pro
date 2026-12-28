import { and, asc, desc, eq, getTableColumns, isNotNull, ne } from 'drizzle-orm';
import { ensureFinanceDocumentSchema, getDb, type Database } from '@/db';
import {
  auditLogs, clients, financeAccounts, financeClassifications, financeEntryDetails, financeFiscalDocuments, financeFiscalDocumentLinks, financeOperations, financeReceipts,
  financialTransactions, subscriptionEvents, users,
} from '@/db/schema';
import type { SessionUser } from '@/lib/auth';
import { isDateKey, saoPauloDateKey } from '@/lib/business-date';
import { chargeAllowed, currentCoverage, cycleCharge, isSubscriptionCharge } from '@/lib/subscription-billing';
import { activeChargeCancellations, cancelledChargeAction } from '@/lib/subscription-events';
import { loadClientBilling, loadOrganizationBilling } from '@/lib/subscription-service';
import { type FinanceEntry, type FinanceSnapshot, type SubscriptionDue } from '@/lib/enterprise-finance';

export type FinanceTx = Parameters<Parameters<Database['transaction']>[0]>[0];
type FinanceReader = Database | FinanceTx;

export async function loadFinanceLedger(organizationId: number, today: string, db: FinanceReader, clientId?: number) {
  const [rows, clientRows, receiptLinks, cancellations] = await Promise.all([
    db.select({
      ...getTableColumns(financialTransactions),
      clientName: clients.name, createdByName: users.name,
      details: getTableColumns(financeEntryDetails),
    }).from(financialTransactions)
      .leftJoin(clients, and(eq(financialTransactions.clientId, clients.id), eq(clients.organizationId, organizationId)))
      .leftJoin(users, and(eq(financialTransactions.createdBy, users.id), eq(users.organizationId, organizationId)))
      .leftJoin(financeEntryDetails, and(eq(financeEntryDetails.transactionId, financialTransactions.id), eq(financeEntryDetails.organizationId, organizationId)))
      .where(and(eq(financialTransactions.organizationId, organizationId), clientId === undefined ? undefined : eq(financialTransactions.clientId, clientId)))
      .orderBy(desc(financialTransactions.transactionDate), desc(financialTransactions.id)),
    db.select({
      id: clients.id, name: clients.name, amount: clients.amount, dueDate: clients.dueDate,
      billingStatus: clients.billingStatus, billingEndsAt: clients.billingEndsAt, blockStatus: clients.blockStatus, createdAt: clients.createdAt,
    }).from(clients).where(and(eq(clients.organizationId, organizationId), clientId === undefined ? undefined : eq(clients.id, clientId))).orderBy(asc(clients.name)),
    db.select({ id: subscriptionEvents.financialTransactionId, startsOn: subscriptionEvents.startsOn, kind: subscriptionEvents.coverageKind }).from(subscriptionEvents)
      .where(and(eq(subscriptionEvents.organizationId, organizationId), isNotNull(subscriptionEvents.financialTransactionId),
        ne(subscriptionEvents.action, cancelledChargeAction),
        clientId === undefined ? undefined : eq(subscriptionEvents.clientId, clientId))),
    activeChargeCancellations(db, organizationId, clientId),
  ]);

  const links = new Set(receiptLinks.map(link => link.id));
  const paidCycles = new Map(receiptLinks.filter(link => link.kind === 'paid' && link.startsOn).map(link => [link.id, link.startsOn]));
  const cancelled = new Set(cancellations.map(charge => charge.transactionId));
  const reversed = new Set(rows.flatMap(row => row.details?.reversesId ? [row.details.reversesId] : []));
  const oldestDate = [...rows.map(row => row.transactionDate), ...clientRows.map(row => row.dueDate)]
    .reduce((date, value) => isDateKey(value) && value < date ? value : date, today);
  const billing = await (clientId === undefined ? loadOrganizationBilling(organizationId, oldestDate, db)
    : loadClientBilling(db, organizationId, clientId, oldestDate).then(({ settings, periods }) => ({
      settings: settings ? new Map([[clientId, settings]]) : new Map<number, NonNullable<typeof settings>>(),
      periods: new Map([[clientId, periods]]),
    })));
  const knownCharges = new Set(rows.filter(entry => entry.type === 'income' && entry.clientId !== null
    && entry.status === 'realized' && !reversed.has(entry.id) && (paidCycles.has(entry.id) || isSubscriptionCharge(entry)))
    .map(entry => String(entry.clientId) + ':' + (paidCycles.get(entry.id) ?? entry.transactionDate)));
  const entries = rows.map(({ organizationId: _organizationId, createdBy: _createdBy, ...entry }): FinanceEntry => {
    const subscription = entry.type === 'income' && entry.clientId !== null && isSubscriptionCharge(entry);
    let covered = false;
    const status = cancelled.has(entry.id) ? 'cancelled' : entry.status;
    if (subscription && entry.clientId && status !== 'cancelled' && !reversed.has(entry.id)) {
      const key = String(entry.clientId) + ':' + entry.transactionDate;
      covered = status === 'planned' && (knownCharges.has(key)
        || currentCoverage(billing.periods.get(entry.clientId) ?? [], entry.transactionDate)?.kind === 'paid');
      if (!covered && status === 'planned') knownCharges.add(key);
    }
    return { ...entry, status, protected: cancelled.has(entry.id) || links.has(entry.id) || subscription, covered };
  });
  const subscriptionDues = clientRows.flatMap((client): SubscriptionDue[] => {
    const key = String(client.id) + ':' + client.dueDate;
    const amount = cycleCharge(client.amount, billing.settings.get(client.id));
    if (amount <= 0 || knownCharges.has(key) || !chargeAllowed(client, billing.periods.get(client.id) ?? [], today)) return [];
    return [{ id: 'client-' + client.id + '-' + client.dueDate, clientId: client.id, clientName: client.name,
      description: 'Assinatura de ' + client.name, dueDate: client.dueDate, amount }];
  });
  return { entries, clientRows, subscriptionDues, billing };
}

export async function financeSnapshot(user: SessionUser): Promise<FinanceSnapshot> {
  const today = saoPauloDateKey();
  const organizationId = user.organizationId;
  const fiscalReady = await ensureFinanceDocumentSchema();
  return getDb().transaction(async tx => {
    const [ledger, accounts, classifications, receipts, operations, audits, fiscalReceipts] = await Promise.all([
      loadFinanceLedger(organizationId, today, tx),
      tx.select({ id: financeAccounts.id, name: financeAccounts.name, kind: financeAccounts.kind, archivedAt: financeAccounts.archivedAt }).from(financeAccounts)
        .where(eq(financeAccounts.organizationId, organizationId)).orderBy(asc(financeAccounts.name)),
      tx.select({
        id: financeClassifications.id, name: financeClassifications.name, kind: financeClassifications.kind,
        financialType: financeClassifications.financialType, parentId: financeClassifications.parentId, reference: financeClassifications.reference,
      }).from(financeClassifications).where(eq(financeClassifications.organizationId, organizationId)).orderBy(asc(financeClassifications.name)),
      tx.select({ id: financeReceipts.id, transactionId: financeReceipts.transactionId, name: financeReceipts.name })
        .from(financeReceipts).where(eq(financeReceipts.organizationId, organizationId)),
      tx.select({
        id: financeOperations.id, target: financeOperations.targetTransactionId, action: financeOperations.action,
        at: financeOperations.createdAt,
      }).from(financeOperations).where(eq(financeOperations.organizationId, organizationId)).orderBy(desc(financeOperations.id)),
      tx.select({ id: auditLogs.entityId, actor: users.name, detail: auditLogs.details }).from(auditLogs)
        .leftJoin(users, and(eq(auditLogs.userId, users.id), eq(users.organizationId, organizationId)))
        .where(and(eq(auditLogs.organizationId, organizationId), eq(auditLogs.entityType, 'finance_operation'))),
      fiscalReady ? tx.select({ id: financeReceipts.id, transactionId: financeFiscalDocumentLinks.transactionId, name: financeReceipts.name })
        .from(financeFiscalDocumentLinks).innerJoin(financeFiscalDocuments, and(eq(financeFiscalDocuments.id, financeFiscalDocumentLinks.documentId),
          eq(financeFiscalDocuments.organizationId, organizationId)))
        .innerJoin(financeReceipts, and(eq(financeReceipts.id, financeFiscalDocuments.receiptId), eq(financeReceipts.organizationId, organizationId)))
        .where(and(eq(financeFiscalDocumentLinks.organizationId, organizationId), ne(financeReceipts.transactionId, financeFiscalDocumentLinks.transactionId))) : [],
    ]);
    const auditsByOperation = new Map(audits.map(row => [row.id, row]));
    const history = operations.map(row => {
      const audit = auditsByOperation.get(String(row.id));
      return { ...row, actor: audit?.actor ?? null, detail: audit?.detail ?? null };
    });
    return {
      today, organizationName: user.organizationName, entries: ledger.entries, subscriptionDues: ledger.subscriptionDues,
      clients: ledger.clientRows.map(client => ({
        id: client.id, name: client.name,
        enrolledOn: Number.isFinite(Date.parse(client.createdAt)) ? saoPauloDateKey(new Date(client.createdAt)) : null,
      })),
      accounts, classifications, receipts: [...receipts, ...fiscalReceipts], history,
    };
  });
}
