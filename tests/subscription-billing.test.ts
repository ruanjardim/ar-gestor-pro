import assert from 'node:assert/strict';
import test from 'node:test';
import { addMonthsToDateKey, isDateKey } from '../lib/business-date.ts';
import { clientDisplayStatus } from '../lib/client-status.ts';
import {
  chargeAllowed, coverageSummary, cycleCharge, legacySubscription, reminderDays, renewalAfter, scheduledReminder,
  type BillingClientState, type Coverage,
} from '../lib/subscription-billing.ts';
import { planBillingOperation } from '../lib/subscription-planning.ts';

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

void test('calcula valores e datas de ciclos bimestral, trimestral, semestral e anual', () => {
  for (const [cycle, months, due] of [
    ['bimonthly', 2, '2027-02-02'], ['quarterly', 3, '2027-03-02'],
    ['semiannual', 6, '2027-06-02'], ['annual', 12, '2027-12-02'],
  ] as const) {
    const settings = { ...monthly, cycle, nextRegularCycle: cycle };
    assert.equal(cycleCharge(29.99, settings), 2999 * months / 100);
    assert.deepEqual(renewalAfter(today, settings), { cycle, nextDueDate: due });
  }
});

void test('registra seis meses com última data inclusiva e vencimento no dia seguinte', () => {
  const result = planBillingOperation(client, monthly, [], today, advance);
  assert.deepEqual(result.coverage, { startsOn: today, endsBefore: '2027-06-02', kind: 'paid' });
  assert.equal(result.receipt?.amount, 180);
  assert.equal(result.nextDueDate, '2027-06-02');
  assert.equal(result.settings.cycle, 'monthly');
  assert.equal(coverageSummary(client, [result.coverage!], today).paidUntil, '2027-06-01');
});

void test('soma parcelas antecipadas consecutivas sem perder dias', () => {
  const periods: Coverage[] = [{ startsOn: '2026-10-02', endsBefore: '2027-04-02', kind: 'paid' }];
  const result = planBillingOperation({ ...client, dueDate: '2027-04-02' }, monthly, periods, today, { ...advance, startMode: 'append' });
  assert.equal(result.coverage?.startsOn, '2027-04-02');
  assert.equal(result.coverage?.endsBefore, '2027-10-02');
  assert.equal(result.nextDueDate, '2027-10-02');
  assert.equal(coverageSummary(client, [...periods, result.coverage!], today).accessUntil, '2027-10-01');
});

void test('rejeita cobertura duplicada e vencimento que antecipa uma cobrança já coberta', () => {
  const payments: Coverage[] = [{ startsOn: today, endsBefore: '2027-06-02', kind: 'paid' }];
  assert.throws(() => planBillingOperation(client, monthly, payments, today, advance), /já tem cobertura/);
  assert.throws(() => planBillingOperation(client, monthly, [], today, { ...advance, nextDueDate: '2027-01-02' }), /respeitar a cobertura/);
  assert.throws(() => planBillingOperation({ ...client, dueDate: '2027-06-02' }, monthly, payments, today,
    { action: 'due', nextDueDate: '2027-02-02', reason: 'Vencimento anterior' }), /respeitar a cobertura/);
});

void test('periodicidade permanente só é alterada se indicada e pode voltar ao ciclo mensal', () => {
  const annual = { ...monthly, cycle: 'annual', nextRegularCycle: 'annual' } as const;
  const kept = planBillingOperation(client, annual, [], today, { ...advance, resumeCycle: 'keep' });
  assert.equal(kept.settings.cycle, 'annual');
  const changed = planBillingOperation(client, annual, [], today, { ...advance, resumeCycle: 'monthly' });
  assert.equal(changed.settings.cycle, 'monthly');
  assert.equal(renewalAfter(changed.nextDueDate, changed.settings).nextDueDate, '2027-07-02');
});

void test('modalidade personalizada usa uma data e retoma o ciclo regular escolhido', () => {
  const result = planBillingOperation(client, monthly, [], today, {
    action: 'cycle', cycle: 'custom', nextRegularCycle: 'quarterly', nextDueDate: '2026-12-20',
    reason: 'Data combinada', planName: 'Plano família',
  });
  assert.equal(result.settings.planName, 'Plano família');
  assert.equal(result.receipt, null);
  assert.equal(cycleCharge(client.amount, result.settings), 90);
  assert.deepEqual(renewalAfter(result.nextDueDate, result.settings), { cycle: 'quarterly', nextDueDate: '2027-03-20' });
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
