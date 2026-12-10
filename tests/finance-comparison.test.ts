import assert from 'node:assert/strict';
import test from 'node:test';
import { financeComparisonWindows, financePercentChange } from '../lib/finance-comparison.ts';

void test('compara a parte transcorrida do mês e limita a referência ao mês anterior', () => {
  assert.deepEqual(financeComparisonWindows({ scope: 'month', start: '2024-03-01', next: '2024-04-01' }, '2024-03-30'), {
    currentEnd: '2024-03-31', previousStart: '2024-02-01', previousEnd: '2024-03-01', partial: true,
  });
  assert.deepEqual(financeComparisonWindows({ scope: 'month', start: '2027-01-01', next: '2027-02-01' }, '2027-01-09'), {
    currentEnd: '2027-01-10', previousStart: '2026-12-01', previousEnd: '2026-12-10', partial: true,
  });
});

void test('compara dias e anos encerrados e exclui períodos futuros', () => {
  assert.deepEqual(financeComparisonWindows({ scope: 'day', start: '2026-12-01', next: '2026-12-02' }, '2026-12-09'), {
    currentEnd: '2026-12-02', previousStart: '2026-11-30', previousEnd: '2026-12-01', partial: false,
  });
  assert.deepEqual(financeComparisonWindows({ scope: 'year', start: '2025-01-01', next: '2026-01-01' }, '2026-12-09'), {
    currentEnd: '2026-01-01', previousStart: '2024-01-01', previousEnd: '2025-01-01', partial: false,
  });
  assert.equal(financeComparisonWindows({ scope: 'month', start: '2027-01-01', next: '2027-02-01' }, '2026-12-09'), null);
});

void test('apresenta apenas variações calculáveis a partir de base positiva', () => {
  assert.equal(financePercentChange(125, 100), 0.25);
  assert.equal(financePercentChange(75, 100), -0.25);
  assert.equal(financePercentChange(50, 0), null);
  assert.equal(financePercentChange(50, Number.NaN), null);
});
