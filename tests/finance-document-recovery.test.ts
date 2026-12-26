import assert from 'node:assert/strict';
import test from 'node:test';
import type { RecognizedDocumentFields } from '../lib/finance-document-fields.ts';
import { isFiscalColumnHeading, mergeFiscalReadings } from '../lib/finance-document-recovery.ts';

const reading = (overrides: Partial<RecognizedDocumentFields> = {}): RecognizedDocumentFields => ({
  kind: 'invoice', direction: '', party: '', taxId: '', issueDate: '', movementDate: '', dueDate: '',
  total: '', discount: '', interest: '', penalty: '', description: '', number: '', accessKey: '',
  method: '', pixId: '', digitableLine: '', barcode: '', installments: [],
  fiscal: { identity: {}, issuer: {}, recipient: {}, totals: {}, items: [] }, ...overrides,
});

void test('segunda leitura vazia não apaga dados fiscais', () => {
  const first = reading({ party: 'Fornecedor Exemplo', fiscal: {
    identity: { series: '1' }, issuer: { name: 'Fornecedor Exemplo' }, recipient: {}, totals: { freight: '29,99' }, items: [],
  }, confidence: { party: 88, 'totals.freight': 81 } });
  const second = reading({ fiscal: {
    identity: { series: '' }, issuer: { name: '' }, recipient: {}, totals: { freight: '', products: '1288,14' }, items: [],
  }, total: '1318,13', confidence: { 'totals.products': 80, total: 83 } });
  const result = mergeFiscalReadings(first, second);
  assert.equal(result.fields.party, first.party);
  assert.equal(result.fields.fiscal?.totals.freight, '29,99');
  assert.equal(result.fields.fiscal?.totals.products, '1288,14');
  assert.equal(result.fields.fiscal?.identity.series, '1');
  assert.equal(result.fields.total, '1318,13');
  assert.equal(result.fields.confidence?.['totals.freight'], 81);
  assert.equal(result.needsReview, false);
});

void test('leituras divergentes preservam o valor e reduzem a confiança para revisão', () => {
  const result = mergeFiscalReadings(reading({ total: '1318,13', confidence: { total: 91 } }),
    reading({ total: '1318,18', confidence: { total: 95 } }));
  assert.equal(result.fields.total, '1318,13');
  assert.equal(result.fields.confidence?.total, 49);
  assert.equal(result.needsReview, true);
});

void test('produtos alinhados por código podem recuperar dados e itens adicionais', () => {
  const first = reading({ fiscal: { identity: {}, issuer: {}, recipient: {}, totals: {}, items: [{ code: '10', description: 'Produto A' }] } });
  const second = reading({ fiscal: { identity: {}, issuer: {}, recipient: {}, totals: {}, items: [
    { code: '10', quantity: '2', total: '20,00' }, { code: '20', description: 'Produto B', total: '5,00' },
  ] }, confidence: { 'items.1.total': 90 } });
  const result = mergeFiscalReadings(first, second);
  assert.deepEqual(result.fields.fiscal?.items, [{ code: '10', description: 'Produto A', quantity: '2', total: '20,00' },
    { code: '20', description: 'Produto B', total: '5,00' }]);
  assert.equal(result.fields.confidence?.['items.1.total'], 90);
});

void test('tabela incompatível não substitui produtos da leitura principal', () => {
  const first = reading({ fiscal: { identity: {}, issuer: {}, recipient: {}, totals: {}, items: [{ code: '10', description: 'Produto A' }] } });
  const second = reading({ fiscal: { identity: {}, issuer: {}, recipient: {}, totals: {}, items: [{ code: '20', description: 'Produto B' }] } });
  const result = mergeFiscalReadings(first, second);
  assert.deepEqual(result.fields.fiscal?.items, first.fiscal?.items);
  assert.equal(result.needsReview, true);
});

void test('cabeçalhos da tabela não são descrições de produto', () => {
  for (const value of ['CÓD. PRODUTO', 'CÓDIGO DO PRODUTO', 'DESCRIÇÃO DO PRODUTO / SERVIÇO', 'VALOR TOTAL']) assert.ok(isFiscalColumnHeading(value), value);
  for (const value of ['FOGAO FS 4B INOX', 'Produto A', 'Código de barras para estoque']) assert.equal(isFiscalColumnHeading(value), false, value);
});

void test('vencimento único não é atribuído a uma nota com múltiplas parcelas', () => {
  const result = mergeFiscalReadings(reading({ dueDate: '2027-01-10' }), reading({ installments: [
    { number: '1', dueDate: '2027-01-10', total: '50,00' }, { number: '2', dueDate: '2027-02-10', total: '50,00' },
  ] }));
  assert.equal(result.fields.dueDate, '');
  assert.equal(result.fields.installments.length, 2);
});
