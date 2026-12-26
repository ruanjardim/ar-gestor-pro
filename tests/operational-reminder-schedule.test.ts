import assert from 'node:assert/strict';
import test from 'node:test';
import { reminderLocalTime, reminderTimeReached, scheduledReminder } from '../lib/operational-reminder-schedule.ts';

const date = (time: string) => new Date('2026-12-26T' + time + ':00-03:00');
void test('cadastro às 19h recebe lembretes às 19h em Brasília', () => {
  const created = '2026-11-20T22:00:12Z';
  assert.equal(reminderLocalTime(created, 'customer:1'), '19:00');
  assert.equal(reminderTimeReached(created, 'customer:1', date('18:59')), false);
  assert.equal(reminderTimeReached(created, 'customer:1', date('19:00')), true);
});
void test('cadastro às 16h recebe lembretes às 16h e recupera execução atrasada', () => {
  const created = '2026-11-20T19:00:00Z';
  assert.equal(reminderTimeReached(created, 'customer:2', date('15:59')), false);
  assert.equal(reminderTimeReached(created, 'customer:2', date('16:00')), true);
  assert.equal(reminderTimeReached(created, 'customer:2', date('16:07')), true);
});
void test('cadastro às 00h30 preserva horário local e não antecipa cadastro futuro', () => {
  assert.equal(reminderLocalTime('2026-11-20T03:30:00Z', 'title:5'), '00:30');
  assert.equal(reminderTimeReached('2026-12-27T03:30:00Z', 'title:5', date('23:59')), false);
});
void test('legado sem horário utiliza distribuição diurna estável', () => {
  const times = new Set(Array.from({length:100}, (_,i)=>reminderLocalTime('', 'customer:'+i)));
  assert.ok(times.size > 20);
  for (const time of times) assert.ok(time >= '09:00' && time <= '18:59');
  assert.equal(reminderLocalTime('', 'customer:42'), reminderLocalTime(null, 'customer:42'));
});
void test('não duplica lembrete já publicado nem gera aviso de título não elegível', () => {
  const draft = {eventKey:'due:customer:1:2026-12-26'};
  const created = '2026-11-20T22:00:00Z';
  assert.equal(scheduledReminder(draft, created, 'customer:1', date('18:59'), new Set()), null);
  assert.equal(scheduledReminder(draft, created, 'customer:1', date('19:00'), new Set()), draft);
  assert.equal(scheduledReminder(draft, created, 'customer:1', date('19:01'), new Set([draft.eventKey])), null);
  assert.equal(scheduledReminder(null, created, 'customer:1', date('19:01'), new Set()), null);
});
