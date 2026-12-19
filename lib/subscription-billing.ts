import { addDaysToDateKey, addMonthsToDateKey, dateKeyDifference, isDateKey } from './business-date.ts';

export const cycleMonths = {
  monthly: 1,
  bimonthly: 2,
  quarterly: 3,
  fourMonths: 4,
  fiveMonths: 5,
  semiannual: 6,
  sevenMonths: 7,
  eightMonths: 8,
  nineMonths: 9,
  tenMonths: 10,
  elevenMonths: 11,
  annual: 12,
} as const;
export type RegularCycle = keyof typeof cycleMonths;
export type BillingCycle = RegularCycle | 'custom';

export function cycleLabel(cycle: BillingCycle) {
  if (cycle === 'custom') return 'Data específica';
  const months = cycleMonths[cycle];
  return months === 1 ? '1 mês' : `${months} meses`;
}

export const creditLabels = {
  courtesy: 'Cortesia', extension: 'Prorrogação de acesso',
  downtime: 'Compensação por indisponibilidade', bonus: 'Bonificação comercial',
} as const;
export type CreditKind = keyof typeof creditLabels;
export const creditLimits = { days: 3650, months: 120 } as const;
export type CreditUnit = keyof typeof creditLimits | 'until';
export const paymentMethods = { pix: 'PIX', cash: 'Dinheiro', card: 'Cartão', transfer: 'Transferência', other: 'Outro' } as const;
export type PaymentMethod = keyof typeof paymentMethods;
export const MAX_ADVANCE_MONTHS = 12;

export const subscriptionChargeLabels = {
  initial: 'Pagamento inicial', monthly: 'Mensalidade', annual: 'Anuidade', one_off: 'Pagamento avulso', contracted: 'Ciclo contratado',
} as const;
export const subscriptionFinancialLabels = {
  pending: 'Aguardando pagamento', paid: 'Pago', overdue: 'Vencido', courtesy: 'Cortesia', exempt: 'Isento',
} as const;
export type SubscriptionChargeType = keyof typeof subscriptionChargeLabels;
export type SubscriptionFinancialStatus = keyof typeof subscriptionFinancialLabels;

export function regularChargeType(cycle: RegularCycle): SubscriptionChargeType {
  return cycle === 'monthly' ? 'monthly' : cycle === 'annual' ? 'annual' : 'contracted';
}

export function unpaidCycleStatus(dueDate: string, today: string): 'overdue' | 'pending' {
  return dueDate < today ? 'overdue' : 'pending';
}

export type BillingClientState = {
  dueDate: string;
  amount: number;
  blockStatus?: string | null;
  lastPaidAt?: string | null;
  billingStatus?: string | null;
  billingEndsAt?: string | null;
};

export type SubscriptionSettings = {
  planName: string;
  cycle: BillingCycle;
  // The regular cycle billed at the next due date. It can differ from the current cycle.
  nextRegularCycle: RegularCycle;
  anchorDay: number;
  revision: number;
};

export type Coverage = {
  startsOn: string;
  endsBefore: string;
  kind: 'paid' | 'exempt' | CreditKind;
  advance?: boolean;
};

export function advanceReferenceCents(monthlyAmount: number, months: number) {
  if (!Number.isInteger(months) || months < 1 || months > MAX_ADVANCE_MONTHS) return null;
  return Math.round(monthlyAmount * 100) * months;
}

export function advancePaymentPrice(monthlyAmount: number, months: number, value: unknown) {
  const referenceCents = advanceReferenceCents(monthlyAmount, months);
  if (referenceCents === null) return null;
  const normalized = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim().replace(',', '.') : '';
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(normalized) || Number(normalized) <= 0) return null;
  const receivedCents = Math.round(Number(normalized) * 100);
  return { receivedCents, referenceCents, differenceCents: referenceCents - receivedCents };
}

export function legacySubscription(dueDate: string): SubscriptionSettings {
  return { planName: '', cycle: 'monthly', nextRegularCycle: 'monthly', anchorDay: Number(dueDate.slice(8, 10)), revision: 0 };
}

export function cycleCharge(monthlyAmount: number, subscription?: Pick<SubscriptionSettings, 'nextRegularCycle'> | null) {
  const cycle = subscription?.nextRegularCycle ?? 'monthly';
  return Math.round(monthlyAmount * 100) * cycleMonths[cycle] / 100;
}

export function renewalAfter(dueDate: string, settings: SubscriptionSettings) {
  const cycle = settings.nextRegularCycle;
  return { cycle, nextDueDate: addMonthsToDateKey(dueDate, cycleMonths[cycle], settings.anchorDay) };
}

export function legacyReliefActive(client: BillingClientState, today: string) {
  return (client.billingStatus === 'exempt' && (!client.billingEndsAt || client.billingEndsAt >= today))
    || (client.billingStatus === 'courtesy' && !!client.billingEndsAt && client.billingEndsAt >= today);
}

export function currentCoverage(periods: readonly Coverage[], today: string) {
  return periods.find(period => period.startsOn <= today && today < period.endsBefore);
}

export function isSubscriptionCharge(entry: { source: string; category: string }) {
  if (entry.source.startsWith('finance_')) return false;
  return ['client_initial_payment', 'client_payment', 'subscription_advance'].includes(entry.source)
    || ['mensalidade de cliente', 'assinatura antecipada'].includes(entry.category.trim().toLocaleLowerCase('pt-BR'));
}

export function coverageBoundaries(client: BillingClientState, periods: readonly Coverage[], today: string) {
  const recordedBoundary = periods.reduce((last, period) => period.endsBefore > last ? period.endsBefore : last, today);
  const legacyBoundary = legacyReliefActive(client, today) && client.billingEndsAt
    ? addDaysToDateKey(client.billingEndsAt, 1) : today;
  const protectedThrough = recordedBoundary > legacyBoundary ? recordedBoundary : legacyBoundary;
  return { protectedThrough, appendAt: client.dueDate > protectedThrough ? client.dueDate : protectedThrough };
}

export function creditEndBefore(startsOn: string, unit: CreditUnit, quantity: number, accessUntil = '') {
  if (!isDateKey(startsOn)) return null;
  if (unit === 'until') return isDateKey(accessUntil) && accessUntil >= startsOn ? addDaysToDateKey(accessUntil, 1) : null;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > creditLimits[unit]) return null;
  return unit === 'days' ? addDaysToDateKey(startsOn, quantity) : addMonthsToDateKey(startsOn, quantity);
}

const dateBr = (value: string) => value.split('-').reverse().join('/');

export function advancePaymentDates(
  startsOn: string, months: number, appendAt: string,
  options?: { mode: 'automatic' | 'custom' | 'legacy'; accessUntil?: string; nextDueDate?: string; protectedThrough?: string },
) {
  if (!isDateKey(startsOn) || !isDateKey(appendAt) || !Number.isInteger(months) || months < 1 || months > MAX_ADVANCE_MONTHS) return null;
  const paidEndsBefore = addMonthsToDateKey(startsOn, months);
  if (!isDateKey(paidEndsBefore)) return null;

  const paidUntil = addDaysToDateKey(paidEndsBefore, -1);
  const startError = startsOn > appendAt
    ? `O início da cobertura precisa ser em ${dateBr(appendAt)} ou antes para evitar um intervalo sem cobertura.`
    : null;
  const calculatedDueDate = paidEndsBefore > appendAt ? paidEndsBefore : appendAt;
  const mode = options?.mode ?? 'automatic';
  const accessUntil = options?.accessUntil ?? paidUntil;
  const accessEndsBefore = isDateKey(accessUntil) ? addDaysToDateKey(accessUntil, 1) : '';
  const accessInvalid = !isDateKey(accessEndsBefore) || (mode === 'custom' ? accessUntil < paidUntil : accessUntil !== paidUntil);
  const accessError = accessInvalid
    ? `Para a quantidade de meses informada, o último dia de acesso esperado é ${dateBr(paidUntil)}.${mode === 'custom' ? ' Informe essa data ou uma posterior válida.' : ''}`
    : null;

  const effectiveEnd = accessError ? paidEndsBefore : accessEndsBefore;
  const suggestedDueDate = effectiveEnd > appendAt ? effectiveEnd : appendAt;
  const floor = mode === 'legacy' && options?.protectedThrough ? options.protectedThrough : appendAt;
  const minDueDate = effectiveEnd > floor ? effectiveEnd : floor;
  const nextDueDate = options?.nextDueDate ?? suggestedDueDate;
  let dueError: string | null = null;
  if (mode === 'automatic' && nextDueDate !== calculatedDueDate) {
    dueError = `O próximo vencimento esperado é ${dateBr(calculatedDueDate)}.`;
  } else if (!isDateKey(nextDueDate) || nextDueDate < minDueDate) {
    dueError = `O próximo vencimento precisa ser em ${dateBr(minDueDate)} ou depois para respeitar a cobertura vigente.`;
  }

  return {
    paidUntil, paidEndsBefore, accessUntil, accessEndsBefore: effectiveEnd, nextDueDate,
    calculatedDueDate, suggestedDueDate, startError, accessError, dueError,
  };
}

export function coverageSummary(client: BillingClientState, periods: readonly Coverage[], today: string) {
  const active = currentCoverage(periods, today);
  const contiguousEnd = [...periods].sort((left, right) => left.startsOn.localeCompare(right.startsOn))
    .reduce((end, period) => period.startsOn <= end && period.endsBefore > end ? period.endsBefore : end, today);
  const paidThrough = periods.filter(period => period.kind === 'paid' && period.endsBefore > today)
    .reduce<string | null>((last, period) => !last || period.endsBefore > last ? period.endsBefore : last, null);
  const creditDays = periods.filter(period => period.kind !== 'paid' && period.endsBefore > today)
    .reduce((days, period) => days + dateKeyDifference(period.endsBefore, period.startsOn > today ? period.startsOn : today), 0);
  return {
    kind: active?.kind ?? null,
    advancePaid: active?.kind === 'paid' && active.advance === true,
    accessUntil: contiguousEnd > today ? addDaysToDateKey(contiguousEnd, -1) : null,
    paidUntil: paidThrough ? addDaysToDateKey(paidThrough, -1) : null,
    creditDays,
    legacyAccessUntil: legacyReliefActive(client, today) ? client.billingEndsAt ?? null
      : (client.dueDate > today && isDateKey(client.dueDate) ? addDaysToDateKey(client.dueDate, -1) : null),
  };
}

export function periodConflicts(periods: readonly Coverage[], startsOn: string, endsBefore: string) {
  return periods.some(period => startsOn < period.endsBefore && period.startsOn < endsBefore);
}

export function chargeAllowed(client: BillingClientState, periods: readonly Coverage[], today: string) {
  return client.blockStatus !== 'cancelled' && isDateKey(client.dueDate) && !legacyReliefActive(client, today)
    && !(client.dueDate < today && currentCoverage(periods, today))
    && !periods.some(period => period.startsOn <= client.dueDate && client.dueDate < period.endsBefore);
}

export function reminderDays(values: { reminderDays?: string; daysBefore?: string }) {
  const raw = values.reminderDays ?? (values.daysBefore || '1');
  return [...new Set(raw.split(',').filter(value => /^(?:[0-9]|[12][0-9]|30)$/.test(value)).map(Number))]
    .sort((left, right) => right - left);
}

export function scheduledReminder(client: BillingClientState, periods: readonly Coverage[], today: string, values: {
  reminderDays?: string; daysBefore?: string; sendLateMessages?: string; lateFrequencyDays?: string;
}) {
  if (!chargeAllowed(client, periods, today)) return null;
  const days = dateKeyDifference(client.dueDate, today);
  if (reminderDays(values).includes(days)) return 'due';
  const configuredFrequency = Number(values.lateFrequencyDays || 3);
  const frequency = Number.isFinite(configuredFrequency) ? Math.max(1, Math.min(30, Math.trunc(configuredFrequency))) : 3;
  if (days < 0 && values.sendLateMessages === 'true' && (Math.abs(days) - 1) % frequency === 0) return 'late';
  return null;
}
