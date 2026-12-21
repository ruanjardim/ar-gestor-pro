import assert from 'node:assert/strict';
import test from 'node:test';
import { interpretDocumentText, parseNFeXml, documentTaxId, isDocumentCashOperation, needsDocumentPaymentProof } from '../lib/finance-document-fields.ts';
import { parseBoletoCode } from '../lib/finance-document-boleto.ts';
import { validFiscalAccessKey, validFiscalTaxId } from '../lib/finance-fiscal-fields.ts';
import { readThermalItems } from '../lib/finance-danfe.ts';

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

void test('boleto de cobrança valida linha digitável, código e os dois ciclos do fator', () => {
  const barcode = '00196169300000136751234567890123456789012345';
  const line = '00191.23454 67890.123457 67890.123457 6 16930000013675';
  const code = parseBoletoCode(barcode);
  assert.ok(code);
  assert.equal(code.total, '136,75');
  assert.deepEqual(parseBoletoCode(line), code);
  assert.deepEqual(parseBoletoCode(code.digitableLine), code);
  assert.equal(parseBoletoCode('9' + code.digitableLine.slice(1)), null);
  assert.equal(code.dueDates.length, 2);
  const recognized = interpretDocumentText('Boleto bancário\nLinha digitável: ' + code.digitableLine + '\nData do documento: 04/12/2026');
  assert.deepEqual([recognized.kind, recognized.barcode, recognized.total, recognized.dueDate], ['boleto', barcode, '136,75', '2027-01-16']);
  assert.equal(interpretDocumentText('Boleto bancário\nLinha digitável: ' + code.digitableLine).dueDate, '');
  assert.equal(parseBoletoCode(line.replace(/^00191/, '00101')), null);
});

void test('boleto distingue o CNPJ do beneficiário e o do pagador', () => {
  const recognized = interpretDocumentText([
    'Boleto bancário', 'Beneficiário   CNPJ   Vencimento',
    'Oficina Horizonte Ltda   12.345.678/0001-95   16/01/2027',
    'Pagador   CNPJ', 'Comércio Fictício Ltda   31.987.654/0001-45',
  ].join('\n'));
  assert.deepEqual([recognized.party, recognized.taxId], ['Oficina Horizonte Ltda', '12345678000195']);
});

void test('DANFE reconhece emitente, CNPJ do fornecedor e prestações na seção fiscal', () => {
  const danfe = [
    'DANFE', 'EMITENTE   CNPJ', 'Fornecedor Exemplo Ltda   12.345.678/0001-95',
    'DESTINATÁRIO   CNPJ', 'Cliente Exemplo   01.987.654/0001-85',
    'DATA DA EMISSÃO   VALOR TOTAL DA NOTA', '04/12/2026   245,70', 'FATURA / DUPLICATAS',
    '001   04/01/2027   R$ 100,00     002   15/02/2027   R$ 145,70',
  ].join('\n');
  const fields = interpretDocumentText(danfe);
  assert.deepEqual([fields.kind, fields.party, fields.taxId, fields.issueDate, fields.total, fields.dueDate],
    ['invoice', 'Fornecedor Exemplo Ltda', '12345678000195', '2026-12-04', '245,70', '']);
  assert.deepEqual(fields.installments, [
    { number: '001', dueDate: '2027-01-04', total: '100,00' },
    { number: '002', dueDate: '2027-02-15', total: '145,70' },
  ]);
});

void test('XML de NF-e preserva vencimento e valor individual de cada duplicata', () => {
  const result = parseNFeXml(xml.replace('<dup><dVenc>2026-12-20</dVenc></dup>', [
    '<dup><nDup>001</nDup><dVenc>2026-12-20</dVenc><vDup>100.00</vDup></dup>',
    '<dup><nDup>002</nDup><dVenc>2027-01-26</dVenc><vDup>30.00</vDup></dup>',
  ].join('')));
  assert.equal(result.dueDate, '');
  assert.deepEqual(result.installments, [
    { number: '001', dueDate: '2026-12-20', total: '100,00' },
    { number: '002', dueDate: '2027-01-26', total: '30,00' },
  ]);
});

void test('XML fiscal distingue o emitente, o destinatário e os tributos de cada item', () => {
  const file = xml.replace('<det><prod><vProd>900.00</vProd></prod></det>',
    '<det nItem="1"><prod><cProd>F01</cProd><xProd>Produto de teste</xProd><CFOP>5102</CFOP><qCom>2.0000</qCom><vProd>100.00</vProd></prod>' +
    '<imposto><ICMS><ICMS00><CST>00</CST><vBC>100.00</vBC><vICMS>18.00</vICMS></ICMS00></ICMS><PIS><PISAliq><CST>01</CST><vPIS>1.65</vPIS></PISAliq></PIS></imposto></det>' +
    '<det nItem="2"><prod><cProd>F02</cProd><xProd>Segundo produto</xProd><vProd>30.00</vProd></prod></det>');
  const result = parseNFeXml(file);
  assert.equal(result.fiscal?.issuer.name, 'Loja de Teste');
  assert.equal(result.fiscal?.recipient.taxId, '23456789000101');
  assert.deepEqual(result.fiscal?.items.map(item => [item.code, item.total]), [['F01', '100,00'], ['F02', '30,00']]);
  assert.equal(result.fiscal?.items[0].cst, '00');
  assert.equal(result.fiscal?.items[0].icms, '18,00');
  assert.equal(result.fiscal?.items[0].pis, '1,65');
});

void test('NFS-e ABRASF reconhece dados estruturados de serviço sem tratá-los como comprovante', () => {
  const result = parseNFeXml('<CompNfse xmlns="http://www.abrasf.org.br/nfse.xsd"><Nfse><InfNfse><Numero>123</Numero>' +
    '<DataEmissao>2026-12-20T10:23:00</DataEmissao><DeclaracaoPrestacaoServico><InfDeclaracaoPrestacaoServico><Servico>' +
    '<Valores><ValorServicos>150.00</ValorServicos><ValorIss>7.50</ValorIss></Valores><ItemListaServico>01.01</ItemListaServico><Discriminacao>Consultoria QA</Discriminacao>' +
    '</Servico></InfDeclaracaoPrestacaoServico></DeclaracaoPrestacaoServico></InfNfse></Nfse></CompNfse>');
  assert.equal(result.kind, 'service');
  assert.equal(result.total, '150,00');
  assert.equal(result.fiscal?.items[0].code, '01.01');
  assert.equal(result.fiscal?.totals.iss, '7,50');
  assert.equal(needsDocumentPaymentProof(result.kind), true);
});

void test('validação fiscal distingue comprimentos, repetição e dígitos verificadores', () => {
  assert.equal(validFiscalTaxId('11222333000181'), true);
  assert.equal(validFiscalTaxId('11222333000180'), false);
  assert.equal(validFiscalTaxId('11111111111'), false);
  const candidates = Array.from({ length: 10 }, (_, digit) => key.slice(0, -1) + digit);
  assert.equal(candidates.filter(validFiscalAccessKey).length, 1);
  assert.equal(validFiscalAccessKey('0'.repeat(44)), false);
});

void test('leitura térmica associa valores impressos a dois produtos e ignora o resumo do pagamento', () => {
  const items = readThermalItems('DANFE NFC-e\n001 Café moído\nQtde: 2 UN: PC Vl Unit: 17,50 Vl Total: 35,00\n' +
    '002 Filtro de papel Qtde: 3 UN: CX Vl Unit: 4,25 Vl Total: 12,75\nValor total 47,75\n');
  assert.deepEqual(items.map(item => [item.code, item.description, item.quantity, item.unitPrice, item.total]),
    [['001', 'Café moído', '2', '17,50', '35,00'], ['002', 'Filtro de papel', '3', '4,25', '12,75']]);
  assert.deepEqual(readThermalItems('001 Produto\nQtde: 2 UN: PC Vl Unit: 17,50'), []);
  assert.deepEqual(readThermalItems('Código Descrição Qtde UN Vl Unit Vl Total\n031 Café moído 2 UN 17,50 35,00').map(item => item.total), ['35,00']);
});

void test('NFC-e modelo 65 preserva dois itens, totais de linha e descrição complementar no XML', () => {
  const sample = xml.replace('<mod>55</mod>', '<mod>65</mod>').replace('<det><prod><vProd>900.00</vProd></prod></det>',
    '<det><prod><cProd>01</cProd><vProd>75.00</vProd></prod><infAdProd>Lote de teste</infAdProd></det>' +
    '<det><prod><cProd>02</cProd><vProd>55.00</vProd></prod></det>');
  const fields = parseNFeXml(sample);
  assert.equal(fields.kind, 'coupon');
  assert.deepEqual(fields.fiscal?.items.map(item => [item.code, item.total, item.notes ?? '']),
    [['01', '75,00', 'Lote de teste'], ['02', '55,00', '']]);
});
