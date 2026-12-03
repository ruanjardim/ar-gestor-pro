import { addDaysToDateKey, addMonthsToDateKey, isDateKey } from './business-date.ts';
import {
  coverageBoundary, creditLabels, cycleCharge, cycleLabels, cycleMonths, legacyReliefActive,
  paymentMethods, periodConflicts, renewalAfter,
  type BillingClientState, type BillingCycle, type Coverage, type CreditKind, type PaymentMethod,
  type RegularCycle, type SubscriptionSettings,
} from './subscription-billing.ts';

export class SubscriptionError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type BillingOperation = 'advance' | 'cycle' | 'due' | 'credit' | 'renew';
export type BillingProposal = {
  action: BillingOperation;
  previousDueDate: string;
  nextDueDate: string;
  settings: SubscriptionSettings;
  coverage: Coverage | null;
  receipt: { amount: number; paidOn: string; method: PaymentMethod | 'unspecified'; months: number } | null;
  reason: string;
};

function input(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function date(value: unknown, label: string) {
  const result = input(value);
  if (!isDateKey(result)) throw new SubscriptionError(`Informe uma data válida para ${label}.`);
  return result;
}

function integer(value: unknown, max: number, label: string) {
  const result = Number(value);
  if (!Number.isInteger(result) || result < 1 || result > max) throw new SubscriptionError(`Informe ${label} entre 1 e ${max}.`);
  return result;
}

function regularCycle(value: unknown) {
  const result = input(value);
  if (!Object.hasOwn(cycleMonths, result)) throw new SubscriptionError('Selecione uma periodicidade válida.');
  return result as RegularCycle;
}

function monetaryValue(value: unknown) {
  const normalized = typeof value === 'number' ? String(value) : input(value).replace(',', '.');
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(normalized) || Number(normalized) <= 0) {
    throw new SubscriptionError('Informe um valor recebido positivo, com até duas casas decimais.');
  }
  return Number(normalized);
}

export function planBillingOperation(client: BillingClientState, settings: SubscriptionSettings, periods: readonly Coverage[],
  today: string, body: Record<string, unknown>): BillingProposal {
  const action = input(body.action);
  const reason = input(body.reason);
  if (reason.length > 1000) throw new SubscriptionError('O motivo ou observação deve ter até 1.000 caracteres.');
  if (!isDateKey(client.dueDate)) throw new SubscriptionError('Corrija a data do cadastro antes de gerenciar a assinatura.', 409);
  const result: BillingProposal = {
    action: action as BillingOperation, previousDueDate: client.dueDate, nextDueDate: client.dueDate,
    settings: { ...settings, revision: settings.revision + 1 }, coverage: null, receipt: null, reason,
  };
  const recordedBoundary = coverageBoundary(periods, today);
  const legacyBoundary = legacyReliefActive(client, today) && client.billingEndsAt
    ? addDaysToDateKey(client.billingEndsAt, 1) : today;
  const protectedThrough = recordedBoundary > legacyBoundary ? recordedBoundary : legacyBoundary;
  const appendAt = client.dueDate > protectedThrough ? client.dueDate : protectedThrough;

  if (action === 'advance') {
    const paidOn = date(body.paidOn, 'a data do pagamento');
    if (paidOn > today) throw new SubscriptionError('A data do pagamento não pode estar no futuro.');
    const months = integer(body.months, 120, 'a quantidade de meses');
    const method = input(body.method);
    if (!Object.hasOwn(paymentMethods, method)) throw new SubscriptionError('Selecione a forma de pagamento.');
    const startsOn = body.startMode === 'append' ? appendAt : date(body.startsOn, 'o início da cobertura');
    if (startsOn > appendAt) throw new SubscriptionError(`O início deve ocorrer até ${appendAt} para evitar um intervalo de acesso sem cobertura.`);
    const endsBefore = addMonthsToDateKey(startsOn, months);
    if (body.accessUntil && date(body.accessUntil, 'o fim da cobertura') !== addDaysToDateKey(endsBefore, -1)) {
      throw new SubscriptionError('O último dia de acesso deve corresponder à quantidade de meses informada.');
    }
    if (endsBefore < today) throw new SubscriptionError('O período antecipado precisa alcançar a data atual ou uma data futura.');
    result.coverage = { startsOn, endsBefore, kind: 'paid' };
    result.receipt = { amount: monetaryValue(body.amount), paidOn, method: method as PaymentMethod, months };
    const defaultDueDate = endsBefore > appendAt ? endsBefore : appendAt;
    result.nextDueDate = body.nextDueDate ? date(body.nextDueDate, 'o próximo vencimento') : defaultDueDate;
    if (body.resumeCycle && body.resumeCycle !== 'keep') {
      const cycle = regularCycle(body.resumeCycle);
      Object.assign(result.settings, { cycle, nextRegularCycle: cycle });
    }
  } else if (action === 'credit') {
    const kind = input(body.creditKind);
    if (!Object.hasOwn(creditLabels, kind)) throw new SubscriptionError('Selecione o tipo de benefício.');
    if (!reason) throw new SubscriptionError('Informe o motivo da concessão.');
    const startsOn = appendAt;
    let endsBefore: string;
    if (body.unit === 'days') endsBefore = addDaysToDateKey(startsOn, integer(body.quantity, 3650, 'a quantidade de dias'));
    else if (body.unit === 'months') endsBefore = addMonthsToDateKey(startsOn, integer(body.quantity, 120, 'a quantidade de meses'));
    else if (body.unit === 'until') endsBefore = addDaysToDateKey(date(body.accessUntil, 'o fim da cobertura'), 1);
    else throw new SubscriptionError('Selecione a unidade da prorrogação.');
    if (endsBefore <= startsOn) throw new SubscriptionError('O último dia de acesso deve ser igual ou posterior ao início do benefício.');
    result.coverage = { startsOn, endsBefore, kind: kind as CreditKind };
    result.nextDueDate = endsBefore;
  } else if (action === 'due' || action === 'cycle') {
    if (!reason) throw new SubscriptionError('Informe o motivo da alteração.');
    if (action === 'cycle') {
      const cycle = input(body.cycle);
      if (!Object.hasOwn(cycleLabels, cycle)) throw new SubscriptionError('Selecione uma periodicidade válida.');
      if ('planName' in body) {
        const planName = input(body.planName);
        if (planName.length > 191) throw new SubscriptionError('O nome do plano deve ter até 191 caracteres.');
        result.settings.planName = planName;
      }
      result.settings.cycle = cycle as BillingCycle;
      result.settings.nextRegularCycle = cycle === 'custom'
        ? regularCycle(body.nextRegularCycle ?? settings.nextRegularCycle) : regularCycle(cycle);
      if (cycle === 'custom') result.nextDueDate = date(body.nextDueDate, 'a próxima cobrança personalizada');
    } else {
      result.nextDueDate = date(body.nextDueDate, 'o novo vencimento');
    }
  } else if (action === 'renew') {
    if (input(body.expectedDueDate) !== client.dueDate) {
      throw new SubscriptionError('O vencimento mudou. Atualize o cadastro antes de confirmar o recebimento.', 409);
    }
    if (legacyReliefActive(client, today)) throw new SubscriptionError('A cobrança está suspensa por um benefício vigente.', 409);
    const renewal = renewalAfter(client.dueDate, settings);
    result.nextDueDate = renewal.nextDueDate;
    result.settings.cycle = renewal.cycle;
    result.settings.nextRegularCycle = renewal.cycle;
    const amount = cycleCharge(client.amount, settings);
    if (!Number.isFinite(amount) || amount < 0) throw new SubscriptionError('Revise o valor mensal da assinatura.');
    result.receipt = amount > 0 ? {
      amount, paidOn: today, method: 'unspecified', months: cycleMonths[renewal.cycle],
    } : null;
    result.coverage = { startsOn: client.dueDate, endsBefore: renewal.nextDueDate, kind: amount > 0 ? 'paid' : 'extension' };
    result.reason = 'Recebimento e renovação do ciclo';
  } else {
    throw new SubscriptionError('Ação de assinatura desconhecida.');
  }

  if (result.coverage && periodConflicts(periods, result.coverage.startsOn, result.coverage.endsBefore)) {
    throw new SubscriptionError('O período já tem cobertura registrada. Adicione o novo período ao final da cobertura existente.', 409);
  }
  if (result.nextDueDate !== client.dueDate || result.coverage || result.settings.cycle === 'custom') {
    const boundary = result.coverage && result.coverage.endsBefore > protectedThrough ? result.coverage.endsBefore : protectedThrough;
    if (result.nextDueDate < boundary && (action !== 'renew' || periods.some(period => period.endsBefore > result.nextDueDate))) {
      throw new SubscriptionError(`O vencimento precisa ser em ${boundary} ou depois para respeitar a cobertura vigente.`, 409);
    }
  }
  if (result.nextDueDate !== client.dueDate && action !== 'renew') result.settings.anchorDay = Number(result.nextDueDate.slice(8, 10));
  return result;
}
