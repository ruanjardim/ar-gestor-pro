import assert from 'node:assert/strict';
import test from 'node:test';
import { clientDueNoticeDays, clientDueTiming, clientLastPaymentDate, listClientsByDueDate } from '../lib/client-due-list.ts';
import { clientDisplayStatus } from '../lib/client-status.ts';
import { dashboardBuckets, sumClientAmounts } from '../lib/dashboard-metrics.ts';
import { firstName } from '../lib/user-name.ts';

void test('extrai o primeiro nome real sem inferir a partir do e-mail', () => {
  assert.equal(firstName('  Ruan   Jardim  '), 'Ruan');
  assert.equal(firstName('Érica'), 'Érica');
  assert.equal(firstName(''), null);
  assert.equal(firstName(null), null);
});

void test('mantém as faixas atuais dos indicadores do dashboard', () => {
  const clients = [
    { id: 1, amount: 30, days: -2, relief: false },
    { id: 2, amount: 40, days: 0, relief: false },
    { id: 3, amount: 50, days: 1, relief: false },
    { id: 4, amount: 60, days: 7, relief: false },
    { id: 5, amount: 70, days: 8, relief: false },
    { id: 6, amount: 80, days: -10, relief: true },
    { id: 7, amount: 90, days: Number.NaN, relief: false },
  ];
  const buckets = dashboardBuckets(clients, (client) => client.days, (client) => client.relief);

  assert.deepEqual(buckets.late.map((client) => client.id), [1]);
  assert.deepEqual(buckets.today.map((client) => client.id), [2]);
  assert.deepEqual(buckets.next.map((client) => client.id), [3, 4]);
  assert.deepEqual(buckets.ok.map((client) => client.id), [5]);
  assert.deepEqual(buckets.relief.map((client) => client.id), [6]);
  assert.equal(Object.values(buckets).flat().some((client) => client.id === 7), false);
  assert.equal(sumClientAmounts(buckets.next), 110);
});

void test('Vencimentos lista toda a carteira em ordem e aplica 3 ou 5 dias nos filtros', () => {
  const today = '2026-12-29';
  const clients = [
    { id: 1, dueDate: '2027-01-10', canSendCharge: true },
    { id: 2, dueDate: '2027-01-03', canSendCharge: true },
    { id: 3, dueDate: '2027-01-04', canSendCharge: true },
    { id: 4, dueDate: today, canSendCharge: true },
    { id: 5, dueDate: '2026-12-22', canSendCharge: true },
    { id: 6, dueDate: '2026-12-30', canSendCharge: false },
    { id: 7, dueDate: '', canSendCharge: false },
    { id: 8, dueDate: '2027-01-01', canSendCharge: true },
  ];

  assert.equal(clientDueNoticeDays(undefined), 5);
  assert.equal(clientDueNoticeDays('3'), 3);
  assert.deepEqual(listClientsByDueDate(clients, today, 'all', 5).map(client => client.id), [5, 4, 6, 8, 2, 3, 1, 7]);
  assert.deepEqual(listClientsByDueDate(clients, today, 'late', 5).map(client => client.id), [5]);
  assert.deepEqual(listClientsByDueDate(clients, today, 'today', 5).map(client => client.id), [4]);
  assert.deepEqual(listClientsByDueDate(clients, today, 'next', 5).map(client => client.id), [8, 2]);
  assert.deepEqual(listClientsByDueDate(clients, today, 'next', 3).map(client => client.id), [8]);
  assert.deepEqual(clientDueTiming(clients[5], today, 5), { remaining: 1, filter: null });
});

void test('antecipa o vencimento sem descaracterizar a cobertura atual ou os estados de outras telas', () => {
  const today = '2026-12-29';
  const now = new Date(`${today}T16:00:00Z`);
  const covered = {
    id: 1, dueDate: '2027-01-03', canSendCharge: true,
    coverage: { kind: 'paid' as const, accessUntil: '2027-01-02' },
  };
  assert.deepEqual(clientDueTiming(covered, today, 5), { remaining: 5, filter: 'next' });
  assert.equal(clientDisplayStatus(covered, now, 5).label, 'Cobertura paga');
  assert.equal(clientDisplayStatus({ dueDate: '2027-01-04' }, now, 5).label, 'Em dia');
  assert.equal(clientDisplayStatus({ dueDate: '2027-01-04' }, now).label, 'Próximo');
  assert.equal(clientLastPaymentDate('2026-12-29T01:30:00.000Z'), '2026-12-28');
  assert.equal(clientLastPaymentDate('2026-12-29'), '2026-12-29');
  assert.equal(clientLastPaymentDate('2026-02-30'), null);
  assert.equal(clientLastPaymentDate(null), null);
});
