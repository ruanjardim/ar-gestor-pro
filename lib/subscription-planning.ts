import { isDateKey } from './business-date.ts';
import {
  advancePaymentDates, advancePaymentPrice, coverageBoundaries, creditEndBefore, creditLabels, creditLimits,
  cycleCharge, cycleMonths, legacyReliefActive, legacySubscription, MAX_ADVANCE_MONTHS,
  paymentMethods, periodConflicts, regularChargeType, renewalAfter,
  type BillingClientState, type BillingCycle, type Coverage, type CreditKind, type PaymentMethod,
  type RegularCycle, type SubscriptionChargeType, type SubscriptionSettings,
} from './subscription-billing.ts';

export class SubscriptionError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type BillingOperation = 'advance' | 'cycle' | 'due' | 'credit' | 'renew' | 'financial' | 'operation';
export type BillingProposal = {
  action: BillingOperation;
  previousDueDate: string;
  nextDueDate: string;
  settings: SubscriptionSettings;
  coverage: Coverage | null;
  accessExtension?: Coverage;
  dateAdjustment?: { calculatedAccessUntil: string; calculatedDueDate: string; accessUntil: string; nextDueDate: string };
  advancePrice?: NonNullable<ReturnType<typeof advancePaymentPrice>>;
  receipt: { amount: number; paidOn: string; method: PaymentMethod | 'unspecified'; months: number } | null;
  charge?: { type: SubscriptionChargeType; status: 'paid' | 'courtesy' | 'exempt'; dueDate: string; previousChargeId?: number };
  operation?: 'active' | 'temporary_blocked' | 'cancelled';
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
  const result = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isInteger(result) || result < 1 || result > max) throw new SubscriptionError(`Informe ${label} entre 1 e ${max}.`);
  return result;
}

function regularCycle(value: unknown) {
  const result = input(value);
  if (!Object.hasOwn(cycleMonths, result)) throw new SubscriptionError('Selecione um intervalo de cobrança de 1 a 12 meses.');
  return result as RegularCycle;
}

function configuredCycle(body: Record<string, unknown>, fallback: RegularCycle): Pick<SubscriptionSettings, 'cycle' | 'nextRegularCycle'> {
  const cycle: BillingCycle = input(body.cycle) === 'custom' ? 'custom' : regularCycle(body.cycle);
  const nextRegularCycle = cycle === 'custom' ? regularCycle(body.nextRegularCycle ?? fallback) : cycle;
  return { cycle, nextRegularCycle };
}

function verifiedPlanName(value: unknown) {
  const name = input(value);
  if (name.length > 191) throw new SubscriptionError('O nome do plano deve ter até 191 caracteres.');
  return name;
}

export function planClientRegistration(client: BillingClientState, today: string,
  subscription: Record<string, unknown> | null, payment: Record<string, unknown> | null,
  benefit: Record<string, unknown> | null = null) {
  const defaults = legacySubscription(client.dueDate);
  const settings = subscription
    ? { ...defaults, ...configuredCycle(subscription, defaults.nextRegularCycle), planName: verifiedPlanName(subscription.planName) }
    : defaults;
  if (subscription?.nextRegularCycle != null) settings.nextRegularCycle = regularCycle(subscription.nextRegularCycle);

  let advance: BillingProposal | null = null;
  const initialReceipt = payment?.mode === 'first';
  if (payment) {
    if (payment.mode != null && !initialReceipt && payment.mode !== 'advance') {
      throw new SubscriptionError('Selecione como registrar o pagamento inicial.');
    }
    const startsOn = date(payment.startsOn, 'o início da cobertura');
    const billedCycle = settings.cycle === 'custom' ? settings.nextRegularCycle : settings.cycle;
    advance = planBillingOperation({ ...client, dueDate: startsOn }, settings, [], today, {
      action: 'advance', paidOn: payment.paidOn, amount: payment.amount, method: payment.method,
      months: initialReceipt ? cycleMonths[billedCycle] : payment.months, startsOn, reason: payment.reason,
      dateMode: payment.accessUntil == null ? 'automatic' : 'custom', accessUntil: payment.accessUntil,
    });
  }

  let credit: BillingProposal | null = null;
  if (benefit) {
    const startsOn = advance?.nextDueDate ?? date(benefit.startsOn, 'o início do benefício');
    if (startsOn < today) throw new SubscriptionError('O benefício inicial precisa começar hoje ou em uma data futura.');
    const periods = [advance?.coverage, advance?.accessExtension].filter((period): period is Coverage => Boolean(period));
    credit = planBillingOperation({ ...client, dueDate: startsOn }, advance?.settings ?? settings, periods, today, {
      ...benefit, action: 'credit',
    });
  }

  const calculatedDue = credit?.nextDueDate ?? advance?.nextDueDate;
  const manualDue = settings.cycle === 'custom' || subscription?.manualDue === true;
  if (calculatedDue && (client.dueDate < calculatedDue || (!manualDue && client.dueDate !== calculatedDue))) {
    const expected = calculatedDue.split('-').reverse().join('/');
    throw new SubscriptionError(manualDue
      ? `A próxima cobrança precisa ser em ${expected} ou depois para respeitar a cobertura.`
      : `A próxima cobrança esperada é ${expected}.`);
  }
  return {
    settings: { ...(credit?.settings ?? advance?.settings ?? settings), anchorDay: defaults.anchorDay },
    dueDate: client.dueDate, advance, credit, initialReceipt,
  };
}

export function planBillingOperation(client: BillingClientState, settings: SubscriptionSettings, periods: readonly Coverage[],
  today: string, body: Record<string, unknown>, firstCycle = false): BillingProposal {
  const action = input(body.action);
  const reason = input(body.reason);
  if (reason.length > 1000) throw new SubscriptionError('O motivo ou observação deve ter até 1.000 caracteres.');
  if (!isDateKey(client.dueDate)) throw new SubscriptionError('Corrija a data do cadastro antes de gerenciar a assinatura.', 409);
  const result: BillingProposal = {
    action: action as BillingOperation, previousDueDate: client.dueDate, nextDueDate: client.dueDate,
    settings: { ...settings, revision: settings.revision + 1 }, coverage: null, receipt: null, reason,
  };
  const { protectedThrough, appendAt } = coverageBoundaries(client, periods, today);

  if (action === 'operation') {
    const status = body.blockStatus;
    if (status !== 'active' && status !== 'temporary_blocked' && status !== 'cancelled') {
      throw new SubscriptionError('Selecione a situação da assinatura.');
    }
    if (!reason) throw new SubscriptionError('Informe o motivo da alteração.');
    if (status === client.blockStatus) throw new SubscriptionError('A assinatura já está nessa situação.', 409);
    if (status === 'temporary_blocked' && (legacyReliefActive(client, today)
      || periods.some(period => period.startsOn <= today && today < period.endsBefore))) {
      throw new SubscriptionError('O acesso possui cobertura vigente e está protegido contra bloqueio.', 409);
    }
    result.operation = status;
    return result;
  }
  if (client.blockStatus === 'cancelled' && action !== 'due' && action !== 'cycle') {
    throw new SubscriptionError('Reative a assinatura antes de registrar uma cobrança.', 409);
  }
  if (action === 'financial') {
    const type = body.chargeType;
    const status = body.financialStatus;
    const contractedType = firstCycle ? 'initial' : regularChargeType(settings.nextRegularCycle);
    if (type !== contractedType && type !== 'one_off') {
      throw new SubscriptionError('Selecione o tipo correspondente ao ciclo contratado.');
    }
    if (status !== 'paid' && status !== 'courtesy' && status !== 'exempt') {
      throw new SubscriptionError('Selecione uma situação financeira para registrar.');
    }
    if (input(body.expectedDueDate) !== client.dueDate) {
      throw new SubscriptionError('O vencimento mudou. Abra novamente a assinatura.', 409);
    }
    if (type !== 'one_off' && legacyReliefActive(client, today)) {
      throw new SubscriptionError('A cobrança está suspensa por um benefício vigente.', 409);
    }
    const dueDate = type === 'one_off' ? date(body.chargeDueDate, 'o pagamento avulso') : client.dueDate;
    result.charge = { type: type === 'one_off' ? type : contractedType, status, dueDate };
    if (type !== 'one_off') {
      result.nextDueDate = renewalAfter(dueDate, settings).nextDueDate;
      result.coverage = { startsOn: dueDate, endsBefore: result.nextDueDate, kind: status };
    }
    if (status === 'paid') {
      const paidOn = date(body.paidOn, 'a data do pagamento');
      if (paidOn > today) throw new SubscriptionError('A data do pagamento não pode estar no futuro.');
      const method = input(body.method);
      if (!Object.hasOwn(paymentMethods, method)) throw new SubscriptionError('Selecione a forma de pagamento.');
      const amount = type === 'one_off' ? advancePaymentPrice(0, 1, body.amount)?.receivedCents : Math.round(cycleCharge(client.amount, settings) * 100);
      if (!amount || !Number.isSafeInteger(amount) || amount < 0) throw new SubscriptionError('Informe um valor recebido positivo, com até duas casas decimais.');
      result.receipt = { amount: amount / 100, paidOn, method: method as PaymentMethod, months: type === 'one_off' ? 0 : cycleMonths[settings.nextRegularCycle] };
      result.reason ||= 'Confirmação do pagamento';
    } else if (!reason) throw new SubscriptionError('Informe o motivo da cortesia ou isenção.');
    if (type === 'one_off') return result;
  } else if (action === 'advance') {
    const paidOn = date(body.paidOn, 'a data do pagamento');
    if (paidOn > today) throw new SubscriptionError('A data do pagamento não pode estar no futuro.');
    const months = integer(body.months, MAX_ADVANCE_MONTHS, 'a quantidade de meses');
    const price = advancePaymentPrice(client.amount, months, body.amount);
    if (!price) throw new SubscriptionError('Informe um valor recebido positivo, com até duas casas decimais.');
    const method = input(body.method);
    if (!Object.hasOwn(paymentMethods, method)) throw new SubscriptionError('Selecione a forma de pagamento.');
    const startsOn = body.startMode === 'append' ? appendAt : date(body.startsOn, 'o início da cobertura');
    const mode = input(body.dateMode) || 'legacy';
    if (mode !== 'automatic' && mode !== 'custom' && mode !== 'legacy') throw new SubscriptionError('Escolha entre datas automáticas ou personalizadas.');
    const dates = advancePaymentDates(startsOn, months, appendAt, {
      mode, protectedThrough,
      accessUntil: body.accessUntil == null || (mode === 'legacy' && body.accessUntil === '') ? undefined : input(body.accessUntil),
      nextDueDate: body.nextDueDate == null || (mode === 'legacy' && body.nextDueDate === '') ? undefined : input(body.nextDueDate),
    });
    if (!dates) throw new SubscriptionError('Não foi possível calcular a cobertura. Revise a data de início e a quantidade de meses.');
    if (dates.startError) throw new SubscriptionError(dates.startError);
    if (dates.accessError) throw new SubscriptionError(dates.accessError);
    if (dates.dueError) throw new SubscriptionError(dates.dueError, mode === 'legacy' ? 409 : 400);
    if (dates.paidEndsBefore < today) throw new SubscriptionError('O período antecipado precisa alcançar a data atual ou uma data futura.');
    result.coverage = { startsOn, endsBefore: dates.paidEndsBefore, kind: 'paid' };
    if (dates.accessEndsBefore > dates.paidEndsBefore) {
      result.accessExtension = { startsOn: dates.paidEndsBefore, endsBefore: dates.accessEndsBefore, kind: 'extension' };
    }
    if (mode === 'custom') {
      result.dateAdjustment = {
        calculatedAccessUntil: dates.paidUntil, calculatedDueDate: dates.calculatedDueDate,
        accessUntil: dates.accessUntil, nextDueDate: dates.nextDueDate,
      };
    }
    result.advancePrice = price;
    result.receipt = { amount: price.receivedCents / 100, paidOn, method: method as PaymentMethod, months };
    result.nextDueDate = dates.nextDueDate;
    if (body.resumeCycle && body.resumeCycle !== 'keep') {
      result.settings.nextRegularCycle = regularCycle(body.resumeCycle);
    }
  } else if (action === 'credit') {
    const kind = input(body.creditKind);
    if (!Object.hasOwn(creditLabels, kind)) throw new SubscriptionError('Selecione o tipo de benefício.');
    if (!reason) throw new SubscriptionError('Informe o motivo da concessão.');
    const startsOn = appendAt;
    const unit = body.unit;
    if (unit !== 'days' && unit !== 'months' && unit !== 'until') throw new SubscriptionError('Selecione a unidade da prorrogação.');
    const quantity = unit === 'until' ? 0 : integer(body.quantity, creditLimits[unit], unit === 'days' ? 'a quantidade de dias' : 'a quantidade de meses');
    const accessUntil = unit === 'until' ? date(body.accessUntil, 'o fim da cobertura') : undefined;
    const endsBefore = creditEndBefore(startsOn, unit, quantity, accessUntil);
    if (!endsBefore) throw new SubscriptionError('O último dia de acesso deve ser igual ou posterior ao início do benefício.');
    result.coverage = { startsOn, endsBefore, kind: kind as CreditKind };
    result.nextDueDate = endsBefore;
  } else if (action === 'due' || action === 'cycle') {
    if (!reason) throw new SubscriptionError('Informe o motivo da alteração.');
    if (action === 'cycle') {
      const schedule = configuredCycle(body, settings.nextRegularCycle);
      if ('planName' in body) {
        result.settings.planName = verifiedPlanName(body.planName);
      }
      Object.assign(result.settings, schedule);
      if (schedule.cycle === 'custom') result.nextDueDate = date(body.nextDueDate, 'a próxima cobrança personalizada');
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

  const coverageEnd = result.accessExtension?.endsBefore ?? result.coverage?.endsBefore;
  if (result.coverage && coverageEnd && periodConflicts(periods, result.coverage.startsOn, coverageEnd)) {
    throw new SubscriptionError('O período já tem cobertura registrada. Adicione o novo período ao final da cobertura existente.', 409);
  }
  if (result.nextDueDate !== client.dueDate || result.coverage || result.settings.cycle === 'custom') {
    const boundary = coverageEnd && coverageEnd > protectedThrough ? coverageEnd : protectedThrough;
    if (result.nextDueDate < boundary && ((action !== 'renew' && action !== 'financial') || periods.some(period => period.endsBefore > result.nextDueDate))) {
      throw new SubscriptionError(`O vencimento precisa ser em ${boundary} ou depois para respeitar a cobertura vigente.`, 409);
    }
  }
  if (result.nextDueDate !== client.dueDate && action !== 'renew' && action !== 'financial') result.settings.anchorDay = Number(result.nextDueDate.slice(8, 10));
  return result;
}
