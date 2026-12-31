import { dateKeyDifference, saoPauloDateKey } from './business-date.ts';
import type { Coverage } from './subscription-billing.ts';

export const PAYMENT_GRACE_DAYS = 5;
export const PAID_HIGHLIGHT_MS = 72 * 60 * 60 * 1000;

export type ClientBlockStatus = 'active' | 'temporary_blocked' | 'permanently_blocked' | 'cancelled';
export type ClientBillingStatus = 'normal' | 'courtesy' | 'exempt';

export type ClientStatusInput = {
  dueDate: string;
  blockStatus?: string | null;
  lastPaidAt?: string | null;
  billingStatus?: string | null;
  billingEndsAt?: string | null;
  coverage?: { kind: Coverage['kind'] | null; accessUntil: string | null; advancePaid?: boolean };
};

export type ClientDisplayStatus = {
  key: 'courtesy' | 'exempt' | 'paid' | 'covered' | 'grace' | 'today' | 'next' | 'current' | 'temporary-blocked' | 'permanently-blocked' | 'cancelled';
  label: string;
  overdueDays: number;
  isAutomaticBlock: boolean;
};

export const dateKey = saoPauloDateKey;

export function daysUntil(date: string, now = new Date()) {
  return dateKeyDifference(date, dateKey(now));
}

export function overdueDays(date: string, now = new Date()) {
  return Math.max(0, -daysUntil(date, now));
}

export function isRecentlyPaid(lastPaidAt?: string | null, now = new Date()) {
  if (!lastPaidAt) return false;
  const paidAt = new Date(lastPaidAt).getTime();
  const elapsed = now.getTime() - paidAt;
  return Number.isFinite(paidAt) && elapsed >= 0 && elapsed < PAID_HIGHLIGHT_MS;
}

export function isBillingReliefActive(client: ClientStatusInput, now = new Date()) {
  if (client.billingStatus !== 'courtesy' && client.billingStatus !== 'exempt') return false;
  if (!client.billingEndsAt) return client.billingStatus === 'exempt';
  return daysUntil(client.billingEndsAt, now) >= 0;
}

export function clientDisplayStatus(client: ClientStatusInput, now = new Date(), upcomingDays = 7): ClientDisplayStatus {
  const overdue = overdueDays(client.dueDate, now);
  if (client.blockStatus === 'cancelled') return { key: 'cancelled', label: 'Cancelada', overdueDays: overdue, isAutomaticBlock: false };
  if (client.coverage?.kind && client.coverage.accessUntil && client.coverage.accessUntil >= dateKey(now)) {
    if (client.coverage.kind === 'exempt') return { key: 'exempt', label: 'Isento', overdueDays: 0, isAutomaticBlock: false };
    if (client.coverage.kind !== 'paid') return { key: 'courtesy', label: 'Cortesia', overdueDays: 0, isAutomaticBlock: false };
    return { key: 'covered', label: client.coverage.advancePaid ? 'Pago antecipadamente' : 'Cobertura paga', overdueDays: 0, isAutomaticBlock: false };
  }

  if (isBillingReliefActive(client, now)) {
    return client.billingStatus === 'courtesy'
      ? { key: 'courtesy', label: 'Cortesia', overdueDays: overdue, isAutomaticBlock: false }
      : { key: 'exempt', label: 'Isento', overdueDays: overdue, isAutomaticBlock: false };
  }
  if (client.blockStatus === 'permanently_blocked') {
    return { key: 'permanently-blocked', label: 'Bloqueio definitivo', overdueDays: overdue, isAutomaticBlock: false };
  }
  if (isRecentlyPaid(client.lastPaidAt, now)) {
    return { key: 'paid', label: 'Pago', overdueDays: overdue, isAutomaticBlock: false };
  }
  if (overdue > PAYMENT_GRACE_DAYS) {
    return { key: 'permanently-blocked', label: 'Bloqueio definitivo', overdueDays: overdue, isAutomaticBlock: true };
  }
  if (client.blockStatus === 'temporary_blocked') {
    return { key: 'temporary-blocked', label: 'Bloqueio temporário', overdueDays: overdue, isAutomaticBlock: false };
  }
  if (overdue > 0) {
    return { key: 'grace', label: `Carência ${overdue}/${PAYMENT_GRACE_DAYS}`, overdueDays: overdue, isAutomaticBlock: false };
  }

  const remaining = daysUntil(client.dueDate, now);
  if (remaining === 0) return { key: 'today', label: 'Hoje', overdueDays: 0, isAutomaticBlock: false };
  if (remaining <= upcomingDays) return { key: 'next', label: 'Próximo', overdueDays: 0, isAutomaticBlock: false };
  return { key: 'current', label: 'Em dia', overdueDays: 0, isAutomaticBlock: false };
}
