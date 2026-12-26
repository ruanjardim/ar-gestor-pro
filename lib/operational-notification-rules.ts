import { dateKeyDifference, isDateKey } from './business-date.ts';
import { notificationPath, type NotificationDestination, type SystemNotification } from './system-notifications.ts';
import type { NotificationAudience } from './notification-audience.ts';

export type OutstandingNotice = {
  key: string;
  direction: 'receivable' | 'payable';
  name: string;
  counterparty: string;
  category: string;
  method: string;
  cents: number;
  due: string;
  registeredAt?: string | null;
  clientId: number | null;
  license: boolean;
  destination: NotificationDestination;
};
export type NoticeDraft = Pick<SystemNotification, 'kind' | 'title' | 'description' | 'tone'> & {
  eventKey: string; license: boolean; destination: string;
  audience?: NotificationAudience; recipientUserId?: number;
};

const date = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', dateStyle: 'short' });
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const noticeMoney = (cents: number) => brl.format(cents / 100);
export const noticeDate = (value: string) => date.format(new Date(value + 'T12:00:00Z'));
const daysLabel = (days: number) => days + (days === 1 ? ' dia' : ' dias');

export function publicNotificationText(value: string) {
  return value.split(/\r?\n| · /).filter(part => !/\b(?:cpf|cnpj|mac address|senha|password|token|device key|chave (?:pix|do dispositivo)|c[oó]digo (?:de barras|de acesso)|ag[eê]ncia|conta banc[aá]ria)\s*[:=]/i.test(part))
    .join(' · ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '')
    .replace(/\b(?:[A-F\d]{2}[:-]){5}[A-F\d]{2}\b/gi, '')
    .replace(/\b(?:\d{3}\.\d{3}\.\d{3}-\d{2}|[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2})\b/gi, '')
    .replace(/(?:\+55\s*)?(?:\(\d{2}\)\s*|\b\d{2}\s+)\d{4,5}[- ]?\d{4}\b/g, '')
    .replace(/\b\d{4,5}-\d{4}\b|\b\d{10,}(?:[ .-]\d+)*\b|\b(?:\d{5}[ .]\d{5}[ .]?){2,}\d+\b/g, '')
    .replace(/\s+/g, ' ').trim();
}

export function reminderNotice(item: OutstandingNotice, today: string): NoticeDraft | null {
  if (item.cents <= 0 || !isDateKey(item.due)) return null;
  const remaining = dateKeyDifference(item.due, today);
  if (remaining > (item.direction === 'receivable' ? 3 : 5)) return null;
  const status = remaining < 0 ? 'Vencido há ' + daysLabel(-remaining)
    : remaining === 0 ? 'Vence hoje' : remaining === 1 ? 'Vence amanhã' : 'Vence em ' + daysLabel(remaining);
  const receivable = item.direction === 'receivable';
  const description = [
    publicNotificationText(item.name), item.counterparty && item.counterparty !== item.name ? publicNotificationText(item.counterparty) : '', publicNotificationText(item.category),
    (receivable ? 'A receber ' : 'A pagar ') + noticeMoney(item.cents), 'Vencimento ' + noticeDate(item.due),
    publicNotificationText(item.method), remaining < 0 ? 'Em atraso' : 'Pendente',
  ].filter(Boolean).join(' · ');
  return {
    eventKey: 'due:' + item.key + ':' + today, kind: item.direction, license: item.license,
    tone: remaining < 0 ? 'danger' : remaining <= 1 ? 'warning' : receivable ? 'income' : 'expense',
    title: (item.license ? 'Licença anual' : receivable ? 'Conta a receber' : 'Conta a pagar') + ' · ' + status,
    description, destination: notificationPath(item.destination),
  };
}

export function operationalSummary(items: OutstandingNotice[], today: string): NoticeDraft {
  const totals = { receivableToday: 0, payableToday: 0, receivableLate: 0, payableLate: 0, income: 0, expense: 0, upcoming: 0 };
  const lateClients = new Set<number>();
  for (const item of items) {
    if (!isDateKey(item.due) || item.cents <= 0) continue;
    const income = item.direction === 'receivable';
    const days = dateKeyDifference(item.due, today);
    if (days === 0) totals[income ? 'receivableToday' : 'payableToday'] += item.cents;
    if (days < 0) {
      totals[income ? 'receivableLate' : 'payableLate'] += item.cents;
      if (income && item.clientId) lateClients.add(item.clientId);
    }
    if (days >= 0 && days <= 7) {
      totals[income ? 'income' : 'expense'] += item.cents;
      if (days > 0) totals.upcoming += 1;
    }
  }
  const description = [
    'Hoje: ' + noticeMoney(totals.receivableToday) + ' a receber e ' + noticeMoney(totals.payableToday) + ' a pagar',
    'Em atraso: ' + lateClients.size + ' cliente(s), ' + noticeMoney(totals.receivableLate) + ' a receber e ' + noticeMoney(totals.payableLate) + ' a pagar',
    'Em 7 dias: ' + noticeMoney(totals.income) + ' em recebimentos e ' + noticeMoney(totals.expense) + ' em despesas previstas',
    totals.upcoming + ' vencimento(s) a partir de amanhã',
  ].join(' · ');
  return {
    eventKey: 'summary:' + today, kind: 'summary', tone: 'info', title: 'Resumo financeiro diário',
    description, license: false, destination: notificationPath({ page: 'finance', section: 'movements' }),
  };
}
