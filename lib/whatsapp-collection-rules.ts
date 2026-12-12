import { addDaysToDateKey, saoPauloTimeZone } from './business-date.ts';

export const reminderOffsets = { due3: 3, due2: 2, due1: 1, due0: 0 } as const;
export const collectionRules = ['due3', 'due2', 'due1', 'due0', 'payment'] as const;
export type CollectionRule = (typeof collectionRules)[number];
export type ReminderRule = keyof typeof reminderOffsets;
export type CollectionKind = CollectionRule | 'manual' | 'renewal';
export type CollectionRules = Record<CollectionRule, { enabled: boolean; time: string }>;
export const defaultCollectionRules: CollectionRules = {
  due3: { enabled: true, time: '09:00' },
  due2: { enabled: true, time: '09:00' },
  due1: { enabled: true, time: '09:00' },
  due0: { enabled: true, time: '09:00' },
  payment: { enabled: true, time: '09:00' },
};

export const collectionLabels: Record<CollectionKind, string> = {
  due3: '3 dias antes', due2: '2 dias antes', due1: '1 dia antes', due0: 'Dia do vencimento',
  payment: 'Pagamento confirmado', renewal: 'Pagamento com renovação', manual: 'Lembrete manual',
};

const stopLine = '\n\nResponda SAIR para cancelar estes avisos.';
const reminder = (name: string, text: string) => ({
  name, body: 'Olá, {{1}}!\n\n' + text + '\n\nVencimento: {{2}}\nValor em aberto: {{3}}' + stopLine,
  samples: ['Maria Silva', '20/12/2026', 'R$ 30,00'],
});
export const collectionTemplates = {
  due3: reminder('ar_assinatura_d3_v1', 'Sua assinatura vence em 3 dias.'),
  due2: reminder('ar_assinatura_d2_v1', 'Sua assinatura vence em 2 dias.'),
  due1: reminder('ar_assinatura_d1_v1', 'Sua assinatura vence amanhã.'),
  due0: reminder('ar_assinatura_d0_v1', 'Sua assinatura vence hoje.'),
  manual: reminder('ar_assinatura_lembrete_v1', 'Este é um lembrete sobre o pagamento da sua assinatura.'),
  payment: {
    name: 'ar_pagamento_confirmado_v1',
    body: 'Olá, {{1}}!\n\nConfirmamos o recebimento do seu pagamento de {{2}}.\n\nObrigado!' + stopLine,
    samples: ['Maria Silva', 'R$ 30,00'],
  },
  renewal: {
    name: 'ar_pagamento_renovado_v1',
    body: 'Olá, {{1}}!\n\nConfirmamos o recebimento do seu pagamento de {{2}} e a renovação da sua assinatura.\n\nNovo vencimento: {{3}}\n\nObrigado!' + stopLine,
    samples: ['Maria Silva', 'R$ 30,00', '20/01/2027'],
  },
} satisfies Record<CollectionKind, { name: string; body: string; samples: string[] }>;

export const collectionTemplateLanguage = 'pt_BR';
export const collectionStates = {
  scheduled: 'Programada', sending: 'Em processamento', accepted: 'Aceita pela Meta',
  sent: 'Enviada', delivered: 'Entregue', read: 'Lida', failed: 'Falha',
  uncertain: 'Envio a confirmar', canceled: 'Cancelada',
} as const;
export type CollectionState = keyof typeof collectionStates;

export function parseCollectionRules(value: unknown): CollectionRules | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rules = value as Partial<Record<CollectionRule, { enabled?: unknown; time?: unknown }>>;
  for (const key of collectionRules) {
    const rule = rules[key];
    if (typeof rule?.enabled !== 'boolean' || typeof rule.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.time)) return null;
  }
  return Object.fromEntries(collectionRules.map(key => [key, { enabled: rules[key]?.enabled, time: rules[key]?.time }])) as CollectionRules;
}

export function normalizeCollectionPhone(value: string) {
  const input = value.trim();
  if (!/^\+?[\d ().-]+$/.test(input)) return null;
  let digits = input.replace(/\D/g, '');
  if (!input.startsWith('+') && digits.startsWith('00')) digits = digits.slice(2);
  else if (!input.startsWith('+') && digits.length >= 10 && digits.length <= 11) digits = '55' + digits;
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  if (digits.startsWith('55') && !/^55[1-9]\d(?:9\d{8}|[2-5]\d{7})$/.test(digits)) return null;
  return digits;
}

const local = new Intl.DateTimeFormat('en-CA', {
  timeZone: saoPauloTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function collectionLocalTime(date: Date) {
  const parts = local.formatToParts(date);
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === name)?.value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

export function reminderSchedule(dueDate: string, kind: ReminderRule, time: string) {
  return addDaysToDateKey(dueDate, -reminderOffsets[kind]) + 'T' + time;
}

export function paymentSchedule(recordedAt: string, time: string) {
  const received = collectionLocalTime(new Date(recordedAt));
  const earliest = received.slice(0, 10) + 'T' + time;
  return earliest > received ? earliest : received;
}

export function isReminderKind(kind: CollectionKind): kind is ReminderRule {
  return Object.hasOwn(reminderOffsets, kind);
}

export function receiptRule(kind: CollectionKind): kind is 'payment' | 'renewal' {
  return kind === 'payment' || kind === 'renewal';
}

export function approvedForRules(rules: CollectionRules, approved: readonly CollectionKind[]) {
  return collectionRules.every(kind => !rules[kind].enabled || approved.includes(kind)
    && (kind !== 'payment' || approved.includes('renewal')));
}

export function isCollectionOptOut(text: string) {
  return /^(sair|parar|cancelar|stop|cancelar avisos)[.!\s]*$/i.test(text.trim());
}

const displayMoney = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const collectionMoney = (cents: number) => displayMoney.format(cents / 100);
export const collectionDate = (day: string) => day.slice(0, 10).split('-').reverse().join('/');
