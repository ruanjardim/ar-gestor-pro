import { addDaysToDateKey, addMonthsToDateKey, isDateKey } from './business-date.ts';
import { financeComparisonWindows, type FinanceScope } from './finance-comparison.ts';
import {
  accountOf, accrualLines, agingBuckets, cashLines, financialResult, historicalOverdue, inWindow,
  isReceivable, openTitles, periodMonths, settlementsByTitle, type FinanceEntry, type FinanceLine,
  type FinanceSnapshot, type FinanceTitle,
} from './enterprise-finance.ts';

export function financePeriod(scope: FinanceScope, value: string, today: string) {
  if (scope === 'day') {
    const start = isDateKey(value) ? value : today;
    return { scope, start, next: addDaysToDateKey(start, 1) };
  }
  const requested = scope === 'year' ? value + '-01-01' : value + '-01';
  const start = isDateKey(requested) ? requested : today.slice(0, scope === 'year' ? 4 : 7) + (scope === 'year' ? '-01-01' : '-01');
  return { scope, start, next: addMonthsToDateKey(start, scope === 'year' ? 12 : 1) };
}

export function preparedFinance(data: FinanceSnapshot) {
  const names = new Map(data.classifications.map(row => [row.id, row.name]));
  const parents = new Map(data.classifications.map(row => [row.id, row.parentId]));
  const fullName = (id: number): string => {
    const parent = parents.get(id);
    if (!parent) return names.get(id) ?? '';
    const name = fullName(parent) + ' / ' + names.get(id);
    parents.delete(id);
    names.set(id, name);
    return name;
  };
  for (const row of data.classifications) if (row.kind === 'category') fullName(row.id);
  const cash = cashLines(data.entries);
  const titles = openTitles(data.entries, data.subscriptionDues, data.today, names);
  return { names, cash, titles, accrual: accrualLines(data.entries, cash) };
}
export type PreparedFinance = ReturnType<typeof preparedFinance>;

export function executiveFinance(model: PreparedFinance, bounds: ReturnType<typeof financePeriod>, today: string) {
  const realized = model.cash.filter(line => line.date <= today);
  const selected = realized.filter(line => inWindow(line.date, bounds.start, bounds.next));
  const open = model.titles.filter(title => title.openCents > 0);
  const receivables = open.filter(isReceivable);
  const payables = open.filter(title => !isReceivable(title));
  const overdue = open.filter(title => title.overdue);
  const projected = bounds.next > today ? open.filter(title => title.dueDate < bounds.next) : [];
  const balance = realized.reduce((total, line) => total + line.cashDelta, 0);
  const projectedValue = projected.reduce((total, title) => total + title.openCents * (isReceivable(title) ? 1 : -1), balance);
  const periods = financeComparisonWindows(bounds, today);
  const previous = periods && realized.filter(line => inWindow(line.date, periods.previousStart, periods.previousEnd));
  const current = periods && selected.filter(line => line.date < periods.currentEnd);
  const comparison = periods && previous?.length && current?.length ? {
    current: financialResult(current), previous: financialResult(previous), ...periods,
    currentStart: bounds.start,
  } : null;
  return { realized, selected, receivables, payables, overdue, projected, balance, projectedValue, comparison, result: financialResult(selected) };
}

export function financeCategory(entry: FinanceEntry | null, names: Map<number, string>) {
  return names.get(entry?.details?.categoryId ?? 0) ?? entry?.category ?? 'Mensalidade de cliente';
}

export function groupByName(lines: FinanceLine[], label: (line: FinanceLine) => string) {
  const byName = new Map<string, number>();
  for (const line of lines) {
    const name = label(line);
    byName.set(name, (byName.get(name) ?? 0) + line.cents);
  }
  return [...byName].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).map(([name, cents]) => ({ name, cents }));
}

export function financeFilters(data: FinanceSnapshot, category: string, center: string) {
  const categoryIds = new Set<number>();
  if (category.startsWith('id:')) {
    categoryIds.add(Number(category.slice(3)));
    const byParent = new Map<number, number[]>();
    for (const item of data.classifications.filter(row => row.kind === 'category')) {
      const children = byParent.get(item.parentId) ?? [];
      children.push(item.id);
      byParent.set(item.parentId, children);
    }
    for (const id of categoryIds) for (const child of byParent.get(id) ?? []) categoryIds.add(child);
  }
  return (entry: FinanceEntry | null) => (!center || entry?.details?.costCenterId === Number(center))
    && (!category || (categoryIds.size ? categoryIds.has(entry?.details?.categoryId ?? 0)
      : (entry?.category ?? 'Mensalidade de cliente') === category.slice(6)));
}

export function financeClassificationOptions(data: FinanceSnapshot, titles?: readonly FinanceTitle[]) {
  const categories = data.classifications.filter(row => row.kind === 'category');
  const entries = titles ? titles.map(row => row.entry) : data.entries;
  const categoryIds = new Set<number>();
  const centerIds = new Set<number>();
  const legacy = new Set<string>();
  const parents = new Map(categories.map(row => [row.id, row.parentId]));

  for (const entry of entries) {
    const categoryId = entry?.details?.categoryId;
    const centerId = entry?.details?.costCenterId;
    if (categoryId && (!titles || parents.has(categoryId))) categoryIds.add(categoryId);
    else legacy.add(entry?.category ?? 'Mensalidade de cliente');
    if (centerId) centerIds.add(centerId);
  }
  if (!titles && data.subscriptionDues.length) legacy.add('Mensalidade de cliente');
  for (const id of categoryIds) {
    const parentId = parents.get(id);
    if (parentId) categoryIds.add(parentId);
  }

  return {
    categories: categories.filter(row => !titles || categoryIds.has(row.id))
      .map(row => ({ value: 'id:' + row.id, label: row.name }))
      .concat([...legacy].sort((a, b) => a.localeCompare(b, 'pt-BR')).map(label => ({ value: 'label:' + label, label }))),
    centers: data.classifications.filter(row => row.kind === 'cost_center' && (!titles || centerIds.has(row.id)))
      .map(row => ({ value: String(row.id), label: row.name })),
  };
}

export function cashProjection(cash: FinanceLine[], titles: FinanceTitle[], start: string, next: string, today: string) {
  const known = cash.filter(line => line.date <= today && line.type !== 'transfer');
  let balance = known.filter(line => line.date < start).reduce((total, line) => total + line.cashDelta, 0);
  const forecastDate = (title: FinanceTitle) => title.dueDate < today ? today : title.dueDate;
  const open = titles.filter(title => title.openCents > 0);
  let expectedBalance = open.filter(title => forecastDate(title) < start)
    .reduce((total, title) => total + title.openCents * (isReceivable(title) ? 1 : -1), balance);
  return periodMonths(start, next).map(period => {
    const monthly = known.filter(line => inWindow(line.date, period.start, period.next));
    const receipts = monthly.reduce((sum, line) => sum + Math.max(line.cashDelta, 0), 0);
    const payments = monthly.reduce((sum, line) => sum - Math.min(line.cashDelta, 0), 0);
    const pending = open.filter(title => inWindow(forecastDate(title), period.start, period.next));
    const expectedReceipts = pending.filter(isReceivable).reduce((sum, title) => sum + title.openCents, 0);
    const expectedPayments = pending.filter(title => !isReceivable(title)).reduce((sum, title) => sum + title.openCents, 0);
    balance += receipts - payments;
    expectedBalance += receipts - payments + expectedReceipts - expectedPayments;
    return {
      ...period, receipts, payments, expectedReceipts, expectedPayments,
      balance: period.start <= today ? balance : null,
      expectedBalance: period.end >= today ? expectedBalance : null,
    };
  });
}

export function accountsBalances(cash: FinanceLine[], today: string) {
  const totals = new Map<number, number>();
  for (const line of cash) {
    if (line.date > today) continue;
    const id = accountOf(line.entry);
    totals.set(id, (totals.get(id) ?? 0) + line.cashDelta);
  }
  return totals;
}

export function businessIntelligence(data: FinanceSnapshot, model: PreparedFinance, start: string, next: string, category: string, center: string) {
  const matches = financeFilters(data, category, center);
  const cash = model.cash.filter(line => line.date <= data.today && matches(line.entry));
  const scopedCash = cash.filter(line => inWindow(line.date, start, next));
  const titles = model.titles.filter(title => matches(title.entry));
  const actualExpenses = scopedCash.filter(line => line.type === 'cost' || line.type === 'expense');
  const entries = data.entries.filter(matches);
  const allocations = settlementsByTitle(entries);
  const flow = cashProjection(cash, titles, start, next, data.today);
  const firstCash = cash.reduce((first, line) => line.date < first ? line.date : first, '9999-12-31');
  const firstOperating = cash.filter(line => ['income', 'cost', 'expense'].includes(line.type))
    .reduce((first, line) => line.date < first ? line.date : first, '9999-12-31');
  const firstEnrollment = data.clients.reduce((first, client) =>
    client.enrolledOn && client.enrolledOn < first ? client.enrolledOn : first, '9999-12-31');
  const periods = flow.map(period => {
    const effectiveEnd = period.end > data.today ? data.today : period.end;
    const operations = scopedCash.filter(line => inWindow(line.date, period.start, period.next));
    const result = financialResult(operations);
    const datesKnown = entries.some(entry => entry.type === 'income' && !entry.protected
      && entry.details?.issueDate && entry.details.issueDate <= effectiveEnd && entry.status !== 'realized');
    const clients = data.clients.filter(client => client.enrolledOn && client.enrolledOn <= data.today
      && inWindow(client.enrolledOn, period.start, period.next)).length;
    const elapsed = period.start <= data.today;
    const known = elapsed && firstOperating < period.next;
    return {
      ...period,
      balance: firstCash < period.next ? period.balance : null,
      income: known ? result.income : null,
      expense: known ? result.cost + result.expense : null,
      result: known ? result.result : null,
      overdue: datesKnown && elapsed ? historicalOverdue(entries, effectiveEnd, allocations) : null,
      clients: elapsed && firstEnrollment < period.next ? clients : null,
    };
  });
  return {
    periods,
    hasIncome: scopedCash.some(line => line.type === 'income'),
    hasExpenses: actualExpenses.length > 0,
    hasCash: cash.some(line => line.date < next),
    hasEnrollment: data.clients.some(row => row.enrolledOn && row.enrolledOn <= data.today && inWindow(row.enrolledOn, start, next)),
    categoryTotals: groupByName(actualExpenses, line => financeCategory(line.entry, model.names)),
    centerTotals: groupByName(actualExpenses, line => model.names.get(line.entry.details?.costCenterId ?? 0) ?? 'Sem centro de custo'),
    aging: agingBuckets(titles, data.today),
  };
}
