import { and, eq, ne, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import type { Database } from '@/db';
import { subscriptionEvents } from '@/db/schema';

type EventReader = Pick<Database, 'select'>;
export const cancelledChargeAction = 'cancel_charge';
export const subscriptionReversal = alias(subscriptionEvents, 'subscription_reversal');

export function activeSubscriptionEvent(db: EventReader) {
  return notExists(db.select({ id: subscriptionReversal.id }).from(subscriptionReversal).where(and(
    eq(subscriptionReversal.reversesEventId, subscriptionEvents.id),
    eq(subscriptionReversal.organizationId, subscriptionEvents.organizationId),
    eq(subscriptionReversal.clientId, subscriptionEvents.clientId),
  )));
}

// Older cancellations used the receipt relation. Keep it readable while allowing a reopened charge to be cancelled again.
const cancelledTransactionId = sql<number>`COALESCE(${subscriptionEvents.chargeTransactionId}, ${subscriptionEvents.financialTransactionId})`;

export function activeChargeCancellations(db: EventReader, organizationId: number, clientId?: number) {
  return db.select({ transactionId: cancelledTransactionId, eventId: subscriptionEvents.id, requestHash: subscriptionEvents.requestHash })
    .from(subscriptionEvents).where(and(
      eq(subscriptionEvents.organizationId, organizationId),
      clientId === undefined ? undefined : eq(subscriptionEvents.clientId, clientId),
      eq(subscriptionEvents.action, cancelledChargeAction), activeSubscriptionEvent(db),
    ));
}

export function subscriptionEntryLink(db: EventReader, organizationId: number, transactionId: number) {
  return db.select({ id: subscriptionEvents.id }).from(subscriptionEvents).where(and(
    eq(subscriptionEvents.organizationId, organizationId),
    or(
      and(ne(subscriptionEvents.action, cancelledChargeAction), eq(subscriptionEvents.financialTransactionId, transactionId)),
      and(eq(subscriptionEvents.action, cancelledChargeAction), eq(cancelledTransactionId, transactionId), activeSubscriptionEvent(db)),
    ),
  )).limit(1);
}
