import { dateKeyDifference, isDateKey, saoPauloTimeZone } from './business-date.ts';

export const billingPendingPath = '/dashboard?cobrancas=pendentes';
export const billingAlertTitle = 'AR Gestor Pro — Alerta Financeiro';
export const billingAlertTypes = [
  { key: 'late', label: 'Clientes vencidos' },
  { key: 'today', label: 'Vencimentos de hoje' },
  { key: 'tomorrow', label: 'Vencimentos de amanhã' },
] as const;

export type BillingAlertType = (typeof billingAlertTypes)[number]['key'];
export type BillingPreferences = Record<BillingAlertType, boolean> & { enabled: boolean; sendAt: string };
export type BillingSummary = Record<BillingAlertType, number> & { overdueCents: number };
export type BillingNotice = BillingSummary & { id: number; createdAt: string; readAt: string | null };
export type BillingNotificationSettings = {
  preferences: BillingPreferences;
  vapidPublicKey: string | null;
};
export type BillingInbox = BillingNotificationSettings & {
  notifications: BillingNotice[];
  unread: number;
};

export const defaultBillingPreferences: BillingPreferences = {
  enabled: false, sendAt: '08:00', late: true, today: true, tomorrow: true,
};

const timeInSaoPaulo = new Intl.DateTimeFormat('en-GB', {
  timeZone: saoPauloTimeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function billingLocalTime(now: Date) {
  return timeInSaoPaulo.format(now);
}

export function isBillingTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function billingAlertType(dueDate: string, today: string, eligible: boolean, amount: number): BillingAlertType | null {
  if (!eligible || !Number.isFinite(amount) || amount <= 0 || !isDateKey(dueDate)) return null;
  const offset = dateKeyDifference(dueDate, today);
  if (offset < 0) return 'late';
  if (offset === 0) return 'today';
  return offset === 1 ? 'tomorrow' : null;
}

export function summarizeBillingAlerts(rows: Iterable<{ dueDate: string; eligible: boolean; amount: number }>, today: string): BillingSummary {
  const result: BillingSummary = { late: 0, today: 0, tomorrow: 0, overdueCents: 0 };
  for (const row of rows) {
    const type = billingAlertType(row.dueDate, today, row.eligible, row.amount);
    if (!type) continue;
    result[type] += 1;
    if (type === 'late') result.overdueCents += Math.round(row.amount * 100);
  }
  return result;
}

export function selectBillingAlerts(summary: BillingSummary, preferences: BillingPreferences): BillingSummary {
  return {
    late: preferences.late ? summary.late : 0,
    today: preferences.today ? summary.today : 0,
    tomorrow: preferences.tomorrow ? summary.tomorrow : 0,
    overdueCents: preferences.late ? summary.overdueCents : 0,
  };
}

export function billingAlertText(summary: BillingSummary) {
  const parts = [
    summary.late ? `${summary.late} ${summary.late === 1 ? 'cliente vencido' : 'clientes vencidos'}` : '',
    summary.today ? `${summary.today} ${summary.today === 1 ? 'vencimento' : 'vencimentos'} hoje` : '',
    summary.tomorrow ? `${summary.tomorrow} ${summary.tomorrow === 1 ? 'vencimento' : 'vencimentos'} amanhã` : '',
  ];
  return parts.filter(Boolean).join(' · ');
}
