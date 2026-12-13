import assert from 'node:assert/strict';
import test from 'node:test';
import { efiChargeExpiration, efiChargeStatus, efiMoneyCents, efiQrImage, parseEfiPayment } from '../lib/efi-pix-rules.ts';

void test('Pix mantém o vencimento civil e dá validade de cinco dias ou pelo menos 24 horas', () => {
  assert.equal(efiChargeExpiration('2026-12-12', new Date('2026-12-12T13:00:00Z')), '2026-12-18T03:00:00.000Z');
  assert.equal(efiChargeExpiration('2026-12-01', new Date('2026-12-12T13:00:00Z')), '2026-12-13T13:00:00.000Z');
  assert.equal(efiChargeStatus('active', '2026-12-12', '2026-12-18T03:00:00Z', new Date('2026-12-13T02:59:00Z')), 'active');
  assert.equal(efiChargeStatus('active', '2026-12-12', '2026-12-18T03:00:00Z', new Date('2026-12-13T03:00:00Z')), 'overdue');
  assert.equal(efiChargeStatus('active', '2026-12-12', '2026-12-18T03:00:00Z', new Date('2026-12-18T03:00:00Z')), 'expired');
});

void test('Pix valida a identidade bancária e distingue tarifa ausente e tarifa zero', () => {
  const payment = { txid: 'a'.repeat(32), endToEndId: 'E12345678' + '9'.repeat(23), horario: '2026-12-12T10:00:00-03:00', valor: '30.00' };
  assert.equal(parseEfiPayment(payment)?.feeCents, null);
  assert.equal(parseEfiPayment({ ...payment, gnExtras: { tarifa: '0.00' } })?.feeCents, 0);
  assert.equal(parseEfiPayment({ ...payment, gnExtras: { tarifa: '0.39' } })?.feeCents, 39);
  assert.equal(parseEfiPayment({ ...payment, gnExtras: { tarifa: '31.00' } })?.feeCents, null);
  assert.equal(parseEfiPayment({ ...payment, devolucoes: [{ status: 'DEVOLVIDO' }] })?.hasRefund, true);
  assert.equal(parseEfiPayment({ ...payment, endToEndId: 'inválido' }), null);
  assert.equal(parseEfiPayment({ ...payment, horario: '2026-12-12' }), null);
  assert.equal(efiMoneyCents('30,00'), null);
  assert.equal(efiQrImage('https://example.test/not-a-qr'), null);
});
