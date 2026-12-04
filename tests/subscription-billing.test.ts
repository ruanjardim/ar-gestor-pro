import assert from 'node:assert/strict';
import test from 'node:test';
import { addMonthsToDateKey, isDateKey } from '../lib/business-date.ts';
import { clientDisplayStatus } from '../lib/client-status.ts';
import {
  advancePaymentDates, advancePaymentPrice, chargeAllowed, coverageSummary, cycleCharge, legacySubscription, reminderDays, renewalAfter, scheduledReminder,
  type BillingClientState, type Coverage,
} from '../lib/subscription-billing.ts';
import { planBillingOperation, planClientRegistration } from '../lib/subscription-planning.ts';

const today = '2026-12-02';
const client: BillingClientState = { dueDate: today, amount: 30, blockStatus: 'active' };
const monthly = legacySubscription(today);
const advance = { action: 'advance', amount: '180.00', paidOn: today, method: 'pix', months: 6, startMode: 'date', startsOn: today };

void test('mantém renovação mensal e o preço de clientes existentes', () => {
  assert.equal(cycleCharge(client.amount), 30);
  assert.equal(monthly.revision, 0);
  assert.deepEqual(renewalAfter(client.dueDate, monthly), { cycle: 'monthly', nextDueDate: '2027-01-02' });
  const renewed = planBillingOperation(client, monthly, [], today, { action: 'renew', expectedDueDate: client.dueDate });
  assert.equal(renewed.receipt?.amount, 30);
  assert.equal(renewed.nextDueDate, '2027-01-02');
});

void test('permite alterar e renovar com qualquer intervalo de 1 a 12 meses', () => {
  for (const [cycle, months, due] of [
    ['monthly', 1, '2027-01-02'], ['bimonthly', 2, '2027-02-02'], ['quarterly', 3, '2027-03-02'],
    ['fourMonths', 4, '2027-04-02'], ['fiveMonths', 5, '2027-05-02'], ['semiannual', 6, '2027-06-02'],
    ['sevenMonths', 7, '2027-07-02'], ['eightMonths', 8, '2027-08-02'], ['nineMonths', 9, '2027-09-02'],
    ['tenMonths', 10, '2027-10-02'], ['elevenMonths', 11, '2027-11-02'], ['annual', 12, '2027-12-02'],
  ] as const) {
    const changed = planBillingOperation(client, monthly, [], today, { action: 'cycle', cycle, reason: 'Intervalo combinado' });
    assert.equal(changed.settings.cycle, cycle);
    assert.equal(changed.settings.nextRegularCycle, cycle);
    assert.equal(changed.nextDueDate, today);
    assert.equal(changed.receipt, null);
    const renewal = planBillingOperation({ ...client, amount: 29.99 }, changed.settings, [], today,
      { action: 'renew', expectedDueDate: today });
    assert.equal(renewal.nextDueDate, due);
    assert.equal(renewal.receipt?.months, months);
    assert.equal(renewal.receipt?.amount, 2999 * months / 100);
  }
});

void test('rejeita intervalos fora da faixa e impede usar data específica como ciclo futuro', () => {
  for (const cycle of ['0', '13', '4.5', 'toString']) {
    assert.throws(() => planBillingOperation(client, monthly, [], today, { action: 'cycle', cycle, reason: 'Teste' }), /1 a 12 meses/);
  }
  assert.throws(() => planBillingOperation(client, monthly, [], today, { ...advance, resumeCycle: 'custom' }), /1 a 12 meses/);
});

void test('no cadastro, sete meses pagos usam o valor recebido e convivem com um ciclo de cinco meses', () => {
  const initial = planClientRegistration({ ...client, dueDate: '2027-07-02' }, today,
    { planName: 'Plano família', cycle: 'fiveMonths' },
    { amount: '130,00', paidOn: today, method: 'pix', startsOn: today, months: 7 });
  assert.equal(initial.settings.planName, 'Plano família');
  assert.equal(initial.settings.nextRegularCycle, 'fiveMonths');
  assert.equal(initial.dueDate, '2027-07-02');
  assert.deepEqual(initial.advance?.coverage, { kind: 'paid', startsOn: today, endsBefore: '2027-07-02' });
  assert.equal(initial.advance?.receipt?.amount, 130);
  assert.equal(cycleCharge(client.amount, initial.settings), 150);
  assert.deepEqual(renewalAfter(initial.dueDate, initial.settings), { cycle: 'fiveMonths', nextDueDate: '2027-12-02' });
});

void test('no cadastro, a data específica respeita a cobertura e pode ser definida sem pagamento', () => {
  const subscription = { cycle: 'custom', nextRegularCycle: 'eightMonths' };
  const payment = { amount: '50', paidOn: today, method: 'pix', startsOn: today, months: 2 };
  const initial = planClientRegistration({ ...client, dueDate: '2027-02-10' }, today, subscription, payment);
  assert.equal(initial.dueDate, '2027-02-10');
  assert.equal(initial.advance?.coverage?.endsBefore, '2027-02-02');
  assert.equal(initial.settings.nextRegularCycle, 'eightMonths');
  assert.equal(planClientRegistration(client, today, subscription, null).advance, null);
  assert.throws(() => planClientRegistration({ ...client, dueDate: '2027-02-01' }, today, subscription, payment), /02\/02\/2027/);
});

void test('no cadastro, o primeiro recebimento, a extensão e a cortesia usam períodos distintos', () => {
  const config = { cycle: 'fourMonths', nextRegularCycle: 'monthly', manualDue: true };
  const payment = { mode: 'first', amount: '100,00', paidOn: today, method: 'pix', startsOn: today, accessUntil: '2027-04-04' };
  const benefit = { creditKind: 'courtesy', unit: 'days', quantity: '7', reason: 'Cortesia inicial' };
  const result = planClientRegistration({ ...client, dueDate: '2027-04-15' }, today, config, payment, benefit);
  assert.equal(result.initialReceipt, true);
  assert.equal(result.advance?.receipt?.months, 4);
  assert.equal(result.advance?.receipt?.amount, 100);
  assert.deepEqual(result.advance?.coverage, { startsOn: today, endsBefore: '2027-04-02', kind: 'paid' });
  assert.deepEqual(result.advance?.accessExtension, { startsOn: '2027-04-02', endsBefore: '2027-04-05', kind: 'extension' });
  assert.deepEqual(result.credit?.coverage, { startsOn: '2027-04-05', endsBefore: '2027-04-12', kind: 'courtesy' });
  assert.equal(result.settings.cycle, 'fourMonths');
  assert.equal(result.settings.nextRegularCycle, 'monthly');
  assert.equal(result.dueDate, '2027-04-15');
  assert.throws(() => planClientRegistration({ ...client, dueDate: '2027-04-11' }, today, config, payment, benefit), /12\/04\/2027/);
});

void test('no cadastro, a cortesia sem recebimento protege o período até a primeira cobrança', () => {
  const initial = planClientRegistration({ ...client, dueDate: '2026-12-09' }, today,
    { cycle: 'monthly' }, null, { startsOn: today, creditKind: 'courtesy', unit: 'until',
      accessUntil: '2026-12-08', reason: 'Período de demonstração' });
  assert.equal(initial.advance, null);
  assert.equal(initial.credit?.receipt, null);
  assert.deepEqual(initial.credit?.coverage, { startsOn: today, endsBefore: '2026-12-09', kind: 'courtesy' });
  assert.equal(initial.dueDate, '2026-12-09');
});

void test('registra seis meses com última data inclusiva e vencimento no dia seguinte', () => {
  const result = planBillingOperation(client, monthly, [], today, advance);
  assert.deepEqual(result.coverage, { startsOn: today, endsBefore: '2027-06-02', kind: 'paid' });
  assert.equal(result.receipt?.amount, 180);
  assert.equal(result.nextDueDate, '2027-06-02');
  assert.equal(result.settings.cycle, 'monthly');
  assert.equal(coverageSummary(client, [result.coverage!], today).paidUntil, '2027-06-01');
});

void test('preenche o último dia de acesso e o vencimento do exemplo de cinco meses', () => {
  const dates = advancePaymentDates(today, 5, today);
  assert.ok(dates);
  assert.equal(dates.accessUntil, '2027-05-01');
  assert.equal(dates.nextDueDate, '2027-05-02');
  assert.equal(dates.accessError, null);
  assert.equal(dates.dueError, null);
  const planned = planBillingOperation(client, monthly, [], today, {
    ...advance, months: 5, dateMode: 'automatic', accessUntil: dates.accessUntil, nextDueDate: dates.nextDueDate,
  });
  assert.equal(planned.coverage?.endsBefore, dates.paidEndsBefore);
  assert.equal(planned.nextDueDate, dates.nextDueDate);
});

for (const [cycle, expectedCycleAmount] of [['monthly', 30], ['semiannual', 180]] as const) {
  for (let months = 1; months <= 12; months += 1) {
    void test(`aceita ${months} mês(es) negociado(s) no ciclo ${cycle} sem trocar a periodicidade`, () => {
      const settings = { ...monthly, cycle, nextRegularCycle: cycle };
      const paid = planBillingOperation(client, settings, [], today, { ...advance, months, amount: '27.35', resumeCycle: 'keep' });
      const month = String(months).padStart(2, '0');
      const nextDueDate = `2027-${month}-02`;
      assert.equal(paid.coverage?.endsBefore, nextDueDate);
      assert.equal(paid.nextDueDate, nextDueDate);
      assert.equal(paid.receipt?.amount, 27.35);
      assert.equal(paid.receipt?.months, months);
      assert.equal(paid.settings.cycle, cycle);
      assert.equal(paid.settings.nextRegularCycle, cycle);
      assert.equal(cycleCharge(client.amount, paid.settings), expectedCycleAmount);
    });
  }
}

void test('aceita os valores comerciais do pedido e limita apenas o número inteiro de meses', () => {
  for (const [months, amount, difference] of [[1, 30, 0], [3, 80, 10], [5, 150, 0], [5, 130, 20], [7, 190, 20], [12, 300, 60]]) {
    const proposal = planBillingOperation(client, monthly, [], today, { ...advance, months, amount });
    assert.equal(proposal.receipt?.amount, amount);
    assert.deepEqual(proposal.advancePrice, { receivedCents: amount * 100, referenceCents: months * 3_000, differenceCents: difference * 100 });
  }
  assert.deepEqual(advancePaymentPrice(29.99, 3, '90,01'), { receivedCents: 9_001, referenceCents: 8_997, differenceCents: -4 });
  for (const months of [0, 2.5, 13, true, [7]]) {
    assert.throws(() => planBillingOperation(client, monthly, [], today, { ...advance, months }), /entre 1 e 12/);
  }
});

void test('calcula o último dia de acesso para meses de 28, 29, 30 e 31 dias', () => {
  for (const [start, accessUntil, nextDueDate] of [
    ['2027-01-31', '2027-02-27', '2027-02-28'],
    ['2028-01-31', '2028-02-28', '2028-02-29'],
    ['2027-03-31', '2027-04-29', '2027-04-30'],
    ['2027-07-31', '2027-08-30', '2027-08-31'],
  ]) {
    const dates = advancePaymentDates(start, 1, start);
    assert.ok(dates);
    assert.equal(dates.accessUntil, accessUntil);
    assert.equal(dates.nextDueDate, nextDueDate);
  }
  assert.equal(advancePaymentDates('2027-02-29', 1, today), null);
  assert.equal(advancePaymentDates(today, 0, today), null);
});

void test('informa as datas esperadas quando os campos automáticos divergem', () => {
  const automatic = { ...advance, dateMode: 'automatic', months: 5, accessUntil: '2027-05-01', nextDueDate: '2027-05-02' };
  assert.throws(() => planBillingOperation(client, monthly, [], today,
    { ...automatic, accessUntil: '2027-04-30' }), /esperado é 01\/05\/2027/);
  assert.throws(() => planBillingOperation(client, monthly, [], today,
    { ...automatic, nextDueDate: '2027-05-03' }), /esperado é 02\/05\/2027/);
});

void test('personaliza o acesso com crédito separado e mantém a primeira data segura para cobrança', () => {
  const customized = {
    ...advance, dateMode: 'custom', months: 5, accessUntil: '2027-05-05', nextDueDate: '2027-05-08',
  };
  const proposal = planBillingOperation(client, monthly, [], today, customized);
  assert.deepEqual(proposal.coverage, { startsOn: today, endsBefore: '2027-05-02', kind: 'paid' });
  assert.deepEqual(proposal.accessExtension, { startsOn: '2027-05-02', endsBefore: '2027-05-06', kind: 'extension' });
  assert.equal(proposal.nextDueDate, '2027-05-08');
  assert.equal(proposal.receipt?.amount, 180);
  assert.equal(proposal.dateAdjustment?.calculatedDueDate, '2027-05-02');
  const recalculated = advancePaymentDates(today, 5, today, { mode: 'custom', accessUntil: '2027-05-05' });
  assert.equal(recalculated?.nextDueDate, '2027-05-06');
  assert.throws(() => planBillingOperation(client, monthly, [], today,
    { ...customized, accessUntil: '2027-04-30' }), /01\/05\/2027/);
  assert.throws(() => planBillingOperation(client, monthly, [], today,
    { ...customized, nextDueDate: '2027-05-05' }), /06\/05\/2027/);
  const existingDue = { ...client, dueDate: '2027-05-15' };
  assert.equal(advancePaymentDates(today, 5, existingDue.dueDate)?.nextDueDate, existingDue.dueDate);
  assert.throws(() => planBillingOperation(existingDue, monthly, [], today,
    customized), /15\/05\/2027/);
});

void test('soma parcelas antecipadas consecutivas sem perder dias', () => {
  const periods: Coverage[] = [{ startsOn: '2026-10-02', endsBefore: '2027-04-02', kind: 'paid' }];
  const alreadyScheduled = { ...monthly, nextRegularCycle: 'annual' } as const;
  const result = planBillingOperation({ ...client, dueDate: '2027-04-02' }, alreadyScheduled, periods, today,
    { ...advance, startMode: 'append', resumeCycle: 'keep' });
  assert.equal(result.coverage?.startsOn, '2027-04-02');
  assert.equal(result.coverage?.endsBefore, '2027-10-02');
  assert.equal(result.nextDueDate, '2027-10-02');
  assert.equal(result.settings.cycle, 'monthly');
  assert.equal(result.settings.nextRegularCycle, 'annual');
  assert.equal(coverageSummary(client, [...periods, result.coverage!], today).accessUntil, '2027-10-01');
});

void test('rejeita cobertura duplicada e vencimento que antecipa uma cobrança já coberta', () => {
  const payments: Coverage[] = [{ startsOn: today, endsBefore: '2027-06-02', kind: 'paid' }];
  assert.throws(() => planBillingOperation(client, monthly, payments, today, advance), /já tem cobertura/);
  assert.throws(() => planBillingOperation(client, monthly, [], today, { ...advance, nextDueDate: '2027-01-02' }), /respeitar a cobertura/);
  assert.throws(() => planBillingOperation({ ...client, dueDate: '2027-06-02' }, monthly, payments, today,
    { action: 'due', nextDueDate: '2027-02-02', reason: 'Vencimento anterior' }), /respeitar a cobertura/);
});

void test('só aplica o ciclo futuro na renovação após a cobertura antecipada', () => {
  const semiannual = { ...monthly, cycle: 'semiannual', nextRegularCycle: 'semiannual' } as const;
  const paid = planBillingOperation(client, semiannual, [], today,
    { ...advance, resumeCycle: 'monthly', months: 5, amount: 130 });
  assert.equal(paid.settings.cycle, 'semiannual');
  assert.equal(paid.settings.nextRegularCycle, 'monthly');
  assert.equal(paid.receipt?.amount, 130);
  assert.equal(paid.nextDueDate, '2027-05-02');
  const dueClient = { ...client, dueDate: paid.nextDueDate };
  const renewal = planBillingOperation(dueClient, paid.settings, [paid.coverage!], dueClient.dueDate,
    { action: 'renew', expectedDueDate: dueClient.dueDate });
  assert.equal(renewal.settings.cycle, 'monthly');
  assert.equal(renewal.settings.nextRegularCycle, 'monthly');
  assert.deepEqual(renewal.coverage, { startsOn: '2027-05-02', endsBefore: '2027-06-02', kind: 'paid' });
  assert.equal(renewal.receipt?.months, 1);
  assert.equal(renewal.receipt?.amount, 30);
  assert.equal(renewal.nextDueDate, '2027-06-02');
});

void test('começa em 04/12/2026, cobre sete meses e volta a cobrar mensalmente em 04/07/2027', () => {
  const start = '2026-12-04';
  const dates = advancePaymentDates(start, 7, start);
  assert.ok(dates);
  assert.equal(dates.paidUntil, '2027-07-03');
  assert.equal(dates.accessUntil, '2027-07-03');
  assert.equal(dates.nextDueDate, '2027-07-04');
  const paid = planBillingOperation({ ...client, dueDate: start }, legacySubscription(start), [], start,
    { ...advance, paidOn: start, startsOn: start, months: 7, amount: 190, resumeCycle: 'keep',
      dateMode: 'automatic', accessUntil: dates.accessUntil, nextDueDate: dates.nextDueDate });
  assert.equal(paid.receipt?.amount, 190);
  assert.deepEqual(renewalAfter(paid.nextDueDate, paid.settings), { cycle: 'monthly', nextDueDate: '2027-08-04' });
});

void test('modalidade personalizada usa uma data e retoma o ciclo regular escolhido', () => {
  const result = planBillingOperation(client, monthly, [], today, {
    action: 'cycle', cycle: 'custom', nextRegularCycle: 'fiveMonths', nextDueDate: '2026-12-20',
    reason: 'Data combinada', planName: 'Plano família',
  });
  assert.equal(result.settings.planName, 'Plano família');
  assert.equal(result.receipt, null);
  assert.equal(cycleCharge(client.amount, result.settings), 150);
  assert.deepEqual(renewalAfter(result.nextDueDate, result.settings), { cycle: 'fiveMonths', nextDueDate: '2027-05-20' });
});

void test('alteração administrativa exige motivo e não reconhece receita nem cobertura de pagamento', () => {
  assert.throws(() => planBillingOperation(client, monthly, [], today, { action: 'due', nextDueDate: '2026-12-16' }), /motivo/);
  const result = planBillingOperation(client, monthly, [], today, { action: 'due', nextDueDate: '2026-12-16', reason: 'Data solicitada' });
  assert.equal(result.nextDueDate, '2026-12-16');
  assert.equal(result.coverage, null);
  assert.equal(result.receipt, null);
});

void test('créditos em dias, meses e data final prorrogam acesso sem receita', () => {
  for (const [body, due] of [
    [{ creditKind: 'downtime', unit: 'days', quantity: 7 }, '2026-12-09'],
    [{ creditKind: 'bonus', unit: 'months', quantity: 2 }, '2027-02-02'],
    [{ creditKind: 'extension', unit: 'until', accessUntil: '2026-12-31' }, '2027-01-01'],
  ] as const) {
    const result = planBillingOperation(client, monthly, [], today, { action: 'credit', ...body, reason: 'Crédito acordado' });
    assert.equal(result.nextDueDate, due);
    assert.equal(result.receipt, null);
    assert.equal(result.coverage?.kind, body.creditKind);
  }
});

void test('cobertura vigente protege acesso e bloqueia a cobrança de uma data coberta ou vencida', () => {
  const periods: Coverage[] = [{ startsOn: today, endsBefore: '2027-06-02', kind: 'paid' }];
  assert.equal(chargeAllowed({ ...client, dueDate: '2027-01-02' }, periods, today), false);
  assert.equal(chargeAllowed({ ...client, dueDate: '2026-11-20' }, periods, today), false);
  assert.equal(chargeAllowed({ ...client, dueDate: '2027-06-02' }, periods, today), true);
  const status = clientDisplayStatus({
    ...client, dueDate: '2026-11-20', blockStatus: 'permanently_blocked',
    coverage: coverageSummary(client, periods, today),
  }, new Date('2026-12-02T18:00:00Z'));
  assert.equal(status.key, 'covered');
  assert.equal(status.isAutomaticBlock, false);
});

void test('lembretes seguem a próxima cobrança em 15, 7, 3 e 0 dias', () => {
  const values = { reminderDays: '15,7,3,0,7,inválido', sendLateMessages: 'true', lateFrequencyDays: '3' };
  assert.deepEqual(reminderDays(values), [15, 7, 3, 0]);
  const renewal = { ...client, dueDate: '2027-06-02' };
  const periods: Coverage[] = [{ startsOn: today, endsBefore: '2027-06-02', kind: 'paid' }];
  for (const date of ['2027-05-18', '2027-05-26', '2027-05-30', '2027-06-02']) {
    assert.equal(scheduledReminder(renewal, periods, date, values), 'due');
  }
  assert.equal(scheduledReminder(renewal, periods, '2027-01-02', values), null);
  assert.equal(scheduledReminder(renewal, periods, '2027-06-03', values), 'late');
  assert.deepEqual(reminderDays({ daysBefore: '1' }), [1]);
  assert.deepEqual(reminderDays({ reminderDays: '', daysBefore: '1' }), []);
});

void test('fim de mês, ano bissexto e restauração do dia de referência', () => {
  assert.equal(addMonthsToDateKey('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonthsToDateKey('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonthsToDateKey('2028-02-29', 12), '2029-02-28');
  assert.equal(addMonthsToDateKey('2028-02-29', 1, 31), '2028-03-31');
  assert.equal(isDateKey('2027-02-29'), false);
  assert.equal(isDateKey('2028-02-29'), true);
  assert.throws(() => planBillingOperation(client, monthly, [], today, { ...advance, accessUntil: '2027-05-31' }), /quantidade de meses/);
});

void test('preserva isenções existentes e cinco dias de carência de clientes sem migração individual', () => {
  const exempt = { ...client, dueDate: '2026-11-20', billingStatus: 'exempt' };
  assert.equal(scheduledReminder(exempt, [], today, { sendLateMessages: 'true' }), null);
  assert.equal(clientDisplayStatus({ ...client, dueDate: '2026-11-27' }, new Date('2026-12-02T18:00:00Z')).key, 'grace');
  assert.equal(clientDisplayStatus({ ...client, dueDate: '2026-11-26' }, new Date('2026-12-02T18:00:00Z')).isAutomaticBlock, true);
});
