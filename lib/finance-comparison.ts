import { addDaysToDateKey, addMonthsToDateKey, isDateKey } from './business-date.ts';

export type FinanceScope = 'day' | 'month' | 'year';
type Totals = { income: number; expense: number; investment: number };
type RealizedPeriod = { start: string; end: string; totals: Totals };
export type FinanceComparison = { current: RealizedPeriod; previous: RealizedPeriod; partial: boolean };

export function financeComparisonWindows(bounds: { scope: FinanceScope; start: string; next: string }, today: string) {
  if (!isDateKey(bounds.start) || !isDateKey(bounds.next) || !isDateKey(today) || bounds.start > today) return null;

  const partial = today < bounds.next;
  if (bounds.scope === 'day') {
    return { currentEnd: bounds.next, previousStart: addDaysToDateKey(bounds.start, -1), previousEnd: bounds.start, partial };
  }

  const shift = bounds.scope === 'month' ? -1 : -12;
  const previousStart = addMonthsToDateKey(bounds.start, shift);
  const comparableEnd = partial ? addDaysToDateKey(addMonthsToDateKey(today, shift), 1) : bounds.start;
  return {
    currentEnd: partial ? addDaysToDateKey(today, 1) : bounds.next,
    previousStart,
    previousEnd: comparableEnd < bounds.start ? comparableEnd : bounds.start,
    partial,
  };
}

export function financePercentChange(current: number, previous: number) {
  return Number.isFinite(current) && Number.isFinite(previous) && previous > 0 ? (current - previous) / previous : null;
}
