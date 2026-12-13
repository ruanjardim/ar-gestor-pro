import assert from 'node:assert/strict';
import test from 'node:test';
import { interpretDocumentText, parseNFeXml, documentTaxId, isDocumentCashOperation, needsDocumentPaymentProof } from '../lib/finance-document-fields.ts';

const key = '35261212345678000190550010000000421000000001';
const xml = '<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe' + key + '">' +
  '<ide><nNF>42</nNF><mod>55</mod><natOp>Compra de materiais</natOp><dhEmi>2026-12-10T20:00:00-03:00</dhEmi></ide>' +
  '<emit><CNPJ>12345678000190</CNPJ><xNome>Loja de Teste</xNome></emit><dest><CNPJ>23456789000101</CNPJ></dest>' +
  '<det><prod><vProd>900.00</vProd></prod></det>' +
  '<total><ICMSTot><vDesc>20.00</vDesc><vNF>130.00</vNF></ICMSTot></total>' +
  '<cobr><dup><dVenc>2026-12-20</dVenc></dup></cobr><pag><detPag><tPag>17</tPag></detPag></pag>' +
  '</infNFe></NFe>';

void test('NF-e diferencia total do produto e do documento sem inferir pagamento ou natureza', () => {
  const fields = parseNFeXml(xml);
  assert.deepEqual([fields.kind, fields.total, fields.discount, fields.party, fields.taxId, fields.number], [
    'invoice', '130,00', '20,00', 'Loja de Teste', '12345678000190', '42',
  ]);
  assert.deepEqual([fields.issueDate, fields.dueDate, fields.accessKey, fields.method, fields.movementDate, fields.direction], [
    '2026-12-10', '2026-12-20', key, 'PIX', '', '',
  ]);
  assert.equal(parseNFeXml(xml.replace('<mod>55', '<mod>65')).kind, 'coupon');
  assert.equal(parseNFeXml(xml.replace('</cobr>', '<dup><dVenc>2027-01-20</dVenc></dup></cobr>')).dueDate, '');
  assert.throws(() => parseNFeXml('<!DOCTYPE NFe>' + xml), /declaração externa/);
  assert.throws(() => parseNFeXml('<outro/>' + xml), /inválido/);
  assert.throws(() => parseNFeXml(xml.replace('http://www.portalfiscal.inf.br/nfe', 'urn:outro')), /NF-e/);
});

void test('PIX brasileiro preserva valores, beneficiário e identificador', () => {
  const id = 'E1234567820261210200012345678901';
  const fields = interpretDocumentText([
    'Comprovante PIX', 'Beneficiário: Cooperativa de Teste', 'CNPJ: 12.345.678/0001-90', 'Valor: R$ 1.234,56',
    'Data da transação: 10/12/2026', 'ID da transação: ' + id, 'Descrição: Materiais de escritório',
  ].join('\n'));
  assert.deepEqual([fields.kind, fields.method, fields.party, fields.taxId, fields.total, fields.movementDate, fields.pixId, fields.direction], [
    'pix', 'PIX', 'Cooperativa de Teste', '12345678000190', '1234,56', '2026-12-10', id, '',
  ]);
  assert.equal(documentTaxId('12.ABC.345/01DE-35'), '12ABC34501DE35');
});

void test('leituras conflitantes, inválidas ou incompletas ficam vazias', () => {
  const fields = interpretDocumentText(['BOLETO', 'Juros e multa R$ 9,99', 'Vencimento 31/02/2026',
    'Valor do documento R$ 31,30', 'Valor a pagar R$ 32,00', 'CPF 123.456.789-00', 'CNPJ 12.345.678/0001-90'].join('\n'));
  assert.deepEqual([fields.total, fields.dueDate, fields.taxId, fields.movementDate, fields.interest], ['', '', '', '', '']);
  assert.equal(interpretDocumentText('NOTA FISCAL\nTotal de produtos 9,50').total, '');
});

void test('o Pix indicado no boleto não torna o boleto um comprovante', () => {
  const boleto = interpretDocumentText('Boleto bancário\nValor a pagar: R$ 50,00\nPague via Pix\nGuarde o comprovante de pagamento');
  const receipt = interpretDocumentText('Banco de Teste\nComprovante de pagamento de boleto\nValor pago: R$ 50,00');
  assert.equal(boleto.kind, 'boleto');
  assert.equal(receipt.kind, 'proof');
  for (const kind of [boleto.kind, 'invoice', 'coupon', 'bill'] as const) assert.ok(needsDocumentPaymentProof(kind));
  assert.ok(needsDocumentPaymentProof('proof', true));
  assert.equal(needsDocumentPaymentProof(receipt.kind), false);
  assert.deepEqual((['schedule', 'postMovement', 'settle', 'link'] as const).map(isDocumentCashOperation), [false, true, true, false]);
});
