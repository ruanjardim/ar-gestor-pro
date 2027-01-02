import assert from 'node:assert/strict';
import test from 'node:test';
import { accountsBalances, businessIntelligence, cashProjection, financeClassificationOptions, financeFilters, financePeriod, preparedFinance } from '../lib/finance-analytics.ts';
import {
  buildSchedule, financialResult, financeSources, isReceivable, readCents, type FinanceDetail, type FinanceEntry, type FinanceSnapshot,
} from '../lib/enterprise-finance.ts';

const today = '2027-03-15';
const baseDetails: FinanceDetail = {
  operationId: null, accountId: null, categoryId: null, costCenterId: null, supplierId: null,
  issueDate: null, competenceDate: null, obligationId: null, reversesId: null,
  principalCents: 0, interestCents: 0, penaltyCents: 0, discountCents: 0, cancelledOn: null,
  reconciledOn: null, reconciliationReference: null,
};
function entry(id: number, input: Partial<Omit<FinanceEntry, 'details'>> & { details?: Partial<FinanceDetail> }): FinanceEntry {
  const { details, ...fields } = input;
  return {
    id, clientId: null, clientName: null, createdByName: null, category: 'Serviço', description: 'Teste',
    amount: 0, type: 'income', transactionDate: today, status: 'realized', settledDate: null,
    source: 'manual', createdAt: today, protected: false, covered: false, ...fields,
    details: details ? { ...baseDetails, ...details } : null,
  };
}
const snapshot = (entries: FinanceEntry[]): FinanceSnapshot => ({
  entries, today, organizationName: 'Empresa de teste',
  subscriptionDues: [], accounts: [], classifications: [], receipts: [], clients: [], history: [],
});

void test('filtros dos títulos mostram apenas classificações do recorte que correspondem a lançamentos', () => {
  const data = snapshot([
    entry(1, { amount: 60, type: 'expense', status: 'planned', category: 'Telefonia', details: { categoryId: 2, costCenterId: 6 } }),
    entry(2, { amount: 50, type: 'expense', status: 'planned', category: 'Compra de créditos' }),
    entry(3, { amount: 80, status: 'planned', category: 'Licenças', details: { categoryId: 3, costCenterId: 7 } }),
    entry(4, { amount: 100, type: 'expense', category: 'Hospedagem paga', details: { categoryId: 4, costCenterId: 7 } }),
  ]);
  data.classifications = [
    { id: 1, kind: 'category', name: 'Operação', parentId: 0, financialType: 'expense', reference: '' },
    { id: 2, kind: 'category', name: 'Telefonia', parentId: 1, financialType: 'expense', reference: '' },
    { id: 3, kind: 'category', name: 'Licenças', parentId: 0, financialType: 'income', reference: '' },
    { id: 4, kind: 'category', name: 'Hospedagem paga', parentId: 0, financialType: 'expense', reference: '' },
    { id: 5, kind: 'category', name: 'Categoria sem lançamento', parentId: 0, financialType: 'expense', reference: '' },
    { id: 6, kind: 'cost_center', name: 'Suporte', parentId: 0, financialType: '', reference: '' },
    { id: 7, kind: 'cost_center', name: 'Comercial', parentId: 0, financialType: '', reference: '' },
  ];
  data.subscriptionDues = [{ id: 'due:12', clientId: 12, clientName: 'Cliente fictício', description: 'Mensalidade', dueDate: today, amount: 40 }];
  const { titles } = preparedFinance(data);
  const payables = titles.filter(row => !isReceivable(row));
  const options = financeClassificationOptions(data, payables);
  assert.deepEqual(options.categories.map(option => option.value), ['id:1', 'id:2', 'label:Compra de créditos']);
  assert.deepEqual(options.centers, [{ value: '6', label: 'Suporte' }]);
  for (const option of options.categories) {
    const match = financeFilters(data, option.value, '');
    assert.ok(payables.some(row => match(row.entry)), option.label);
  }
  assert.deepEqual(financeClassificationOptions(data, payables.slice(1)).categories, [{ value: 'label:Compra de créditos', label: 'Compra de créditos' }]);
  assert.deepEqual(financeClassificationOptions(data, titles.filter(isReceivable)).categories.map(option => option.value),
    ['id:3', 'label:Mensalidade de cliente']);
  assert.ok(financeClassificationOptions(data).categories.some(option => option.value === 'id:4'));
});

void test('valida centavos e preserva o total e o dia de referência das parcelas', () => {
  assert.equal(readCents('150,07'), 15007);
  assert.equal(readCents('-18,05', true), -1805);
  assert.equal(readCents('-18,05'), null);
  assert.equal(readCents('1,005'), null);
  assert.equal(readCents('1.234,56'), null);
  const common = { issueDate: '2028-01-31', competenceDate: '2028-01-01', dueDate: '2028-01-31', cents: 10000, count: 4, interval: 1 };
  const installments = buildSchedule({ ...common, cents: 10001, mode: 'installments' });
  assert.deepEqual(installments.map(row => row.cents), [2501, 2500, 2500, 2500]);
  assert.deepEqual(installments.map(row => row.dueDate), ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
  assert.ok(installments.every(row => row.competenceDate === common.competenceDate && row.issueDate === common.issueDate));
  const recurring = buildSchedule({ ...common, mode: 'recurring' });
  assert.ok(recurring.every(row => row.cents === 10000));
  assert.equal(recurring[1].competenceDate, '2028-02-01');
  assert.equal(recurring[1].issueDate, '2028-02-29');
});

void test('calcula principal em aberto, saldo e DRE sem duplicar parcelas ou transferências', () => {
  const model = preparedFinance(snapshot([
    entry(1, { amount: 100.01, status: 'planned', source: financeSources.obligation, transactionDate: '2027-03-02',
      details: { competenceDate: '2027-02-28', issueDate: '2027-02-27' } }),
    entry(2, { amount: 41.24, source: financeSources.settlement,
      details: { obligationId: 1, principalCents: 4000, interestCents: 120, penaltyCents: 50, discountCents: 46, accountId: 2 } }),
    entry(3, { type: 'transfer', amount: 20, source: financeSources.transferOut, details: { accountId: 2 } }),
    entry(4, { type: 'transfer', amount: 20, source: financeSources.transferIn, details: { accountId: 3 } }),
    entry(5, { type: 'contribution', amount: 100, source: financeSources.opening, details: { accountId: 2 } }),
    entry(6, { type: 'expense', amount: 10.04 }),
  ]));
  assert.equal(model.titles[0].openCents, 6001);
  assert.equal(model.titles[0].status, 'partial');
  assert.equal(model.titles[0].overdue, true);
  assert.equal(financialResult(model.cash).income, 4124);
  assert.equal(financialResult(model.accrual).income, 10125);
  assert.equal(model.accrual.find(line => line.entry.id === 1)?.date, '2027-02-28');
  assert.deepEqual(Object.fromEntries(accountsBalances(model.cash, today)), { 0: -1004, 2: 12124, 3: 2000 });
  const { start, next } = financePeriod('month', '2027-03', today);
  const [cash] = cashProjection(model.cash, model.titles, start, next, today);
  assert.equal(cash.receipts, 14124);
  assert.equal(cash.payments, 1004);
  assert.equal(cash.expectedBalance, 19121);
  assert.equal(cashProjection(model.cash, model.titles, '2027-04-01', '2027-05-01', today)[0].expectedBalance, 19121);
});

void test('estornos preservam a movimentação original e reabrem o principal na data correta', () => {
  const model = preparedFinance(snapshot([
    entry(1, { amount: 100, type: 'expense', status: 'planned', source: financeSources.obligation }),
    entry(2, { amount: 100, type: 'expense', transactionDate: '2027-03-04', source: financeSources.settlement,
      details: { obligationId: 1, principalCents: 10000 } }),
    entry(3, { amount: 100, type: 'expense', source: financeSources.reversal,
      details: { obligationId: 1, principalCents: 10000, reversesId: 2 } }),
  ]));
  assert.equal(model.titles[0].status, 'pending');
  assert.equal(model.titles[0].openCents, 10000);
  assert.deepEqual(model.cash.map(line => line.cashDelta), [-10000, 10000]);
  assert.equal(financialResult(model.accrual).expense, 10000);
});

void test('BI filtra centro e subcategoria e usa somente datas e saldos rastreáveis na inadimplência', () => {
  const data = snapshot([
    entry(1, { amount: 50, type: 'expense', details: { categoryId: 2, costCenterId: 3 } }),
    entry(2, { amount: 60, transactionDate: '2027-02-05', status: 'planned', details: { issueDate: '2027-02-01' } }),
    entry(3, { amount: 30, transactionDate: '2027-02-06', status: 'planned', protected: true }),
  ]);
  data.classifications = [
    { id: 1, kind: 'category', name: 'Operação', parentId: 0, financialType: 'expense', reference: '' },
    { id: 2, kind: 'category', name: 'Software', parentId: 1, financialType: 'expense', reference: '' },
    { id: 3, kind: 'cost_center', name: 'Suporte', parentId: 0, financialType: '', reference: '' },
  ];
  const model = preparedFinance(data);
  assert.equal(financeFilters(data, 'id:1', '3')(data.entries[0]), true);
  const bi = businessIntelligence(data, model, '2027-01-01', '2027-05-01', '', '');
  assert.deepEqual(bi.periods.map(row => row.overdue), [null, 6000, 6000, null]);
  assert.deepEqual(bi.periods.map(row => row.expense), [null, null, 5000, null]);
  assert.deepEqual(bi.periods.map(row => row.balance), [null, null, -5000, null]);
  assert.deepEqual(bi.categoryTotals, [{ name: 'Operação / Software', cents: 5000 }]);
  assert.deepEqual(bi.centerTotals, [{ name: 'Suporte', cents: 5000 }]);
  assert.equal(bi.aging.find(row => row.name === '31–60 dias')?.cents, 9000);
  assert.equal(bi.hasEnrollment, false);
});
