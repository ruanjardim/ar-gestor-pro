import assert from 'node:assert/strict';
import test from 'node:test';
import { addDaysToDateKey } from '../lib/business-date.ts';
import { operationalSummary, publicNotificationText, reminderNotice, type OutstandingNotice } from '../lib/operational-notification-rules.ts';
import { notificationPath, parseNotificationPath } from '../lib/system-notifications.ts';

const day = '2026-12-11';
const base: OutstandingNotice = {
  key: 'title:1', direction: 'receivable', name: 'Cliente fictício', counterparty: '', category: 'Mensalidade',
  method: 'PIX', cents: 2550, due: day, clientId: 1, license: false, destination: { page: 'client', clientId: 1 },
};

void test('réguas de 3 e 5 dias, vencimento atual, atraso e saldo após baixa parcial', () => {
  for (const [direction, first] of [['receivable', 3], ['payable', 5]] as const) {
    assert.equal(reminderNotice({ ...base, direction, due: addDaysToDateKey(day, first + 1) }, day), null);
    for (let days: number = first; days >= -9; days -= 1) {
      const notice = reminderNotice({ ...base, direction, due: addDaysToDateKey(day, days), cents: 1077 }, day);
      assert.match(notice?.title ?? '', days > 1 ? new RegExp('Vence em ' + days)
        : days === 1 ? /Vence amanhã/ : days === 0 ? /Vence hoje/ : new RegExp('Vencido há ' + -days));
      assert.match(notice?.description ?? '', /10,77/);
    }
  }
  assert.equal(reminderNotice({ ...base, cents: 0 }, day), null);
  const changed = reminderNotice({ ...base, due: addDaysToDateKey(day, 2), license: true }, day);
  assert.equal(changed?.eventKey, reminderNotice(base, day)?.eventKey);
  assert.notEqual(reminderNotice(base, addDaysToDateKey(day, 1))?.eventKey, changed?.eventKey);
  assert.equal(changed?.license, true);
});

void test('o resumo usa valores por natureza, soma previstos e conta cliente vencido uma vez', () => {
  const late = addDaysToDateKey(day, -1);
  const summary = operationalSummary([
    base, { ...base, due: late }, { ...base, due: late, key: 'title:2' },
    { ...base, direction: 'payable', due: late, cents: 1200 }, { ...base, direction: 'payable', cents: 4360 },
    { ...base, due: addDaysToDateKey(day, 7), cents: 2500 },
  ], day);
  assert.match(summary.description, /25,50 a receber e R\$\s*43,60 a pagar/);
  assert.match(summary.description, /1 cliente\(s\).*51,00 a receber e R\$\s*12,00 a pagar/);
  assert.match(summary.description, /50,50 em recebimentos e R\$\s*43,60 em despesas previstas/);
});

void test('destinos são locais e os textos omitem identificadores sensíveis', () => {
  const path = notificationPath({ page: 'finance', section: 'payable', transactionId: 108 });
  assert.deepEqual(parseNotificationPath(path), { page: 'finance', section: 'payable', transactionId: 108 });
  assert.equal(parseNotificationPath('https://example.test/dashboard?cliente=1'), null);
  assert.equal(parseNotificationPath('/dashboard?cliente=-1'), null);
  const text = publicNotificationText('Ruan (21) 99999-9898 · loja@example.test · senha: exemplo · 123.456.789-00');
  assert.match(text, /Ruan/);
  assert.doesNotMatch(text, /99999|example|senha|123\.456/);
});
