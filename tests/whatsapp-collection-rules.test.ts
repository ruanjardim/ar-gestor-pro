import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approvedForRules, collectionLocalTime, collectionTemplates, defaultCollectionRules, isCollectionOptOut, normalizeCollectionPhone,
  parseCollectionRules, paymentSchedule, reminderSchedule,
} from '../lib/whatsapp-collection-rules.ts';

void test('regras preservam os horários locais, inclusive na virada de ano', () => {
  assert.deepEqual(parseCollectionRules(defaultCollectionRules), defaultCollectionRules);
  assert.equal(parseCollectionRules({ ...defaultCollectionRules, due1: { enabled: true, time: '24:00' } }), null);
  assert.equal(reminderSchedule('2027-01-02', 'due3', '09:00'), '2026-12-30T09:00');
  assert.equal(collectionLocalTime(new Date('2026-12-12T02:00:00Z')), '2026-12-11T23:00');
  assert.equal(paymentSchedule('2026-12-12T02:00:00Z', '09:00'), '2026-12-11T23:00');
  assert.equal(paymentSchedule('2026-12-12T11:00:00Z', '09:00'), '2026-12-12T09:00');
});

void test('WhatsApp mantém o código do país e só reconhece pedidos explícitos de cancelamento', () => {
  assert.equal(normalizeCollectionPhone('(21) 99163-5584'), '5521991635584');
  assert.equal(normalizeCollectionPhone('0055 (21) 99163-5584'), '5521991635584');
  assert.equal(normalizeCollectionPhone('+1 (202) 555-0100'), '12025550100');
  assert.equal(normalizeCollectionPhone('+55 (21) 555-01'), null);
  assert.equal(normalizeCollectionPhone('whatsapp:+5521991635584'), null);
  assert.equal(isCollectionOptOut('  SAIR. '), true);
  assert.equal(isCollectionOptOut('Quero saber como cancelar o plano'), false);
});

void test('modelos apresentam todos os parâmetros na ordem configurada', () => {
  for (const template of Object.values(collectionTemplates)) {
    const values = [...template.body.matchAll(/\{\{(\d+)\}\}/g)].map(item => Number(item[1]));
    assert.deepEqual(values, template.samples.map((_, index) => index + 1));
    assert.match(template.body, /Responda SAIR/);
  }
  assert.equal(approvedForRules(defaultCollectionRules, ['due3', 'due2', 'due1', 'due0', 'payment']), false);
  assert.equal(approvedForRules(defaultCollectionRules, ['due3', 'due2', 'due1', 'due0', 'payment', 'renewal']), true);
});
