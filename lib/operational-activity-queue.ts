import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { auditLogs, clients, financeOperations, financialTransactions, organizations } from '@/db/schema';
import { ledgerCents } from '@/lib/enterprise-finance';
import type { FinanceTx } from '@/lib/finance-ledger';
import { operationalActivityRule } from '@/lib/operational-activity-rules';
import { noticeMoney, publicNotificationText, type NoticeDraft } from '@/lib/operational-notification-rules';
import { notificationPath, type NotificationDestination } from '@/lib/system-notifications';

export function pendingOperationalActivities(tx: FinanceTx, now: string, organizationId?: number) {
  const entityId = sql<number>`CAST(${auditLogs.entityId} AS UNSIGNED)`;
  const transactionId = sql<number>`COALESCE(${auditLogs.notificationTransactionId},
    CASE WHEN ${auditLogs.entityType} = 'financial_transaction' THEN ${entityId} ELSE ${financeOperations.targetTransactionId} END)`;
  return tx.select({
    id: auditLogs.id, organizationId: auditLogs.organizationId, actorId: auditLogs.userId, action: auditLogs.action,
    clientId: clients.id, clientName: clients.name, transactionId: financialTransactions.id,
    amount: financialTransactions.amount, transactionType: financialTransactions.type, transactionStatus: financialTransactions.status,
  }).from(auditLogs)
    .innerJoin(organizations, and(eq(organizations.id, auditLogs.organizationId), eq(organizations.status, 'active')))
    .leftJoin(clients, and(eq(auditLogs.entityType, 'client'), eq(clients.id, entityId), eq(clients.organizationId, auditLogs.organizationId)))
    .leftJoin(financeOperations, and(eq(auditLogs.entityType, 'finance_operation'), eq(financeOperations.id, entityId),
      eq(financeOperations.organizationId, auditLogs.organizationId)))
    .leftJoin(financialTransactions, and(eq(financialTransactions.id, transactionId), eq(financialTransactions.organizationId, auditLogs.organizationId)))
    .where(and(eq(auditLogs.notificationPending, true), lte(auditLogs.createdAt, now),
      organizationId === undefined ? undefined : eq(auditLogs.organizationId, organizationId)))
    .orderBy(asc(auditLogs.id)).limit(100);
}

type Activity = Awaited<ReturnType<typeof pendingOperationalActivities>>[number];

export function activityNotice(activity: Activity): NoticeDraft | null {
  const rule = operationalActivityRule(activity.action);
  if (!rule || (rule.audience === 'personal' && !activity.actorId)) return null;
  let destination: NotificationDestination = { page: 'dashboard' };
  if (rule.destination === 'client' && activity.clientId) destination = { page: 'client', clientId: activity.clientId };
  if (rule.destination === 'finance') {
    destination = {
      page: 'finance', transactionId: activity.transactionId ?? undefined,
      section: activity.transactionStatus === 'planned' ? activity.transactionType === 'income' ? 'receivable' : 'payable' : 'movements',
    };
  }
  const subject = publicNotificationText(activity.clientName ?? '').slice(0, 100);
  const amount = activity.action === 'subscription_reverse_payment' && activity.amount !== null
    ? noticeMoney(ledgerCents(activity.amount)) : '';
  return {
    eventKey: 'activity:' + activity.id, kind: 'activity', tone: 'info', license: activity.action === 'finance_appLicense',
    title: rule.title, description: [subject, amount].filter(Boolean).join(' · ') || 'Operação registrada no AR Gestor Pro.',
    destination: notificationPath(destination), audience: rule.audience,
    recipientUserId: rule.audience === 'personal' ? activity.actorId ?? undefined : undefined,
  };
}
