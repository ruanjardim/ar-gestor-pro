import { billingLocalTime } from './billing-alerts.ts';

// Legacy rows without a recorded creation timestamp are distributed predictably
// across 09:00–18:59, rather than inventing a historical registration time.
export function reminderLocalTime(createdAt: string | null | undefined, key: string) {
  if (createdAt && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/i.test(createdAt)) {
    const registered = new Date(createdAt);
    if (Number.isFinite(registered.getTime())) return billingLocalTime(registered);
  }
  let hash = 0;
  for (const char of key) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  const minutes = 9 * 60 + hash % 600;
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
}

export function reminderTimeReached(createdAt: string | null | undefined, key: string, now: Date) {
  if (createdAt && Number.isFinite(Date.parse(createdAt)) && Date.parse(createdAt) > now.getTime()) return false;
  return billingLocalTime(now) >= reminderLocalTime(createdAt, key);
}

// Catch up within the same business day if a cron invocation is delayed.
export function scheduledReminder<T extends { eventKey: string }>(draft: T | null, createdAt: string | null | undefined,
  key: string, now: Date, alreadyPublished: ReadonlySet<string>): T | null {
  if (!draft || alreadyPublished.has(draft.eventKey) || !reminderTimeReached(createdAt, key, now)) return null;
  return draft;
}
