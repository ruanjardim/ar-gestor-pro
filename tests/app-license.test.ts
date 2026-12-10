import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { licenseEnd, parseAppLicenseDraft } from '../lib/app-license.ts';

const today = '2028-02-29';
const base = { action: 'configure', requestId: randomUUID(), mode: 'paid', status: 'pending',
  amount: '12,00', activatedOn: today, dueOn: today, accountId: '0' };

void test('licença anual ajusta o dia de ativação em ano bissexto e aceita vencimento manual', () => {
  assert.equal(licenseEnd(today), '2029-02-28');
  assert.equal(licenseEnd('2026-10-31'), '2027-10-31');
  assert.equal(licenseEnd('2026-02-30'), '');
  assert.equal(parseAppLicenseDraft(base, today).expiresOn, '2029-02-28');
  assert.equal(parseAppLicenseDraft({ ...base, expiresOn: '2029-03-10', amount: '10,00' }, today).amountCents, 1000);
  assert.equal(parseAppLicenseDraft({ ...base, expiresOn: '2029-03-10' }, today).expiresOn, '2029-03-10');
});

void test('isenção descarta campos financeiros e recebimento exige valor, data civil, forma e conta', () => {
  const exempt = parseAppLicenseDraft({ ...base, mode: 'exempt', status: 'paid', amount: '99', paymentMethod: 'pix' }, today);
  assert.deepEqual([exempt.amountCents, exempt.dueOn, exempt.paidOn, exempt.method, exempt.accountId], [0, null, null, '', null]);
  assert.throws(() => parseAppLicenseDraft({ ...base, amount: '12,001' }, today), /valor anual/);
  assert.throws(() => parseAppLicenseDraft({ ...base, status: 'paid', paidOn: today }, today), /forma de pagamento/);
  assert.throws(() => parseAppLicenseDraft({ ...base, status: 'paid', paidOn: '2028-03-01', paymentMethod: 'pix' }, today), /até hoje/);
  assert.equal(parseAppLicenseDraft({ ...base, status: 'paid', paidOn: today, paymentMethod: 'pix' }, today).paidOn, today);
});
