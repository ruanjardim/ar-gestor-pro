import { dateKeyDifference, isDateKey, saoPauloDateKey } from './business-date.ts';

export const clientDueNoticeKey = 'clientDueNoticeDays';
export const clientDueNoticeChoices = ['3', '5'] as const;
export type ClientDueFilter = 'all' | 'late' | 'today' | 'next';

type ClientDueDate = { id: number; dueDate: string; canSendCharge?: boolean };

export function isClientDueNoticeChoice(value: unknown) {
  return clientDueNoticeChoices.some(choice => choice === value);
}

export function clientDueNoticeDays(value: unknown) {
  return isClientDueNoticeChoice(value) ? Number(value) : 5;
}

export function clientDueTiming(client: ClientDueDate, today: string, noticeDays: number) {
  const remaining = isDateKey(client.dueDate) ? dateKeyDifference(client.dueDate, today) : null;
  let filter: Exclude<ClientDueFilter, 'all'> | null = null;
  if (client.canSendCharge === true && remaining !== null) {
    if (remaining < 0) filter = 'late';
    else if (remaining === 0) filter = 'today';
    else if (remaining <= noticeDays) filter = 'next';
  }
  return { remaining, filter };
}

export function listClientsByDueDate<T extends ClientDueDate>(clients: readonly T[], today: string, filter: ClientDueFilter, noticeDays: number) {
  return clients.map(client => ({ client, ...clientDueTiming(client, today, noticeDays) }))
    .filter(row => filter === 'all' || row.filter === filter)
    .sort((left, right) => (left.remaining ?? Number.MAX_SAFE_INTEGER) - (right.remaining ?? Number.MAX_SAFE_INTEGER)
      || left.client.id - right.client.id)
    .map(row => row.client);
}

export function clientLastPaymentDate(lastPaidAt?: string | null) {
  if (!lastPaidAt) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(lastPaidAt)) return isDateKey(lastPaidAt) ? lastPaidAt : null;
  const date = new Date(lastPaidAt);
  return Number.isFinite(date.getTime()) ? saoPauloDateKey(date) : null;
}
