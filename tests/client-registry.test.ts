import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clientRegistryPrimaryPhone,
  clientRegistrySearchText,
  clientRegistryTaxId,
  formatClientRegistryDueDate,
  formatClientTaxId,
  type ClientRegistryRecord,
} from '../lib/client-registry.ts';

const client: ClientRegistryRecord = {
  id: 42,
  name: 'Empresa Horizonte',
  phone: '11911112222',
  phones: [{ phone: '11987654321' }, { phone: '1133334444' }],
  whatsapp: '5511912345678',
  taxId: '12ABC34501DE35',
  email: 'contato@horizonte.example',
  dueDate: '2026-12-18',
};

void test('formata CPF, CNPJ alfanumérico e vencimento sem alterar os valores cadastrados', () => {
  assert.equal(formatClientTaxId('12345678901'), '123.456.789-01');
  assert.equal(formatClientTaxId(client.taxId ?? ''), '12.ABC.345/01DE-35');
  assert.equal(formatClientRegistryDueDate(client.dueDate), '18/12/2026');
  assert.equal(formatClientRegistryDueDate('2026-02-30'), '');
});

void test('usa somente o telefone principal na célula cadastral', () => {
  assert.equal(clientRegistryPrimaryPhone(client), '11987654321');
  assert.equal(clientRegistryPrimaryPhone({ ...client, phones: [] }), client.phone);
});

void test('localiza cliente pelos campos permitidos na listagem', () => {
  const search = clientRegistrySearchText(client).toLowerCase();
  for (const term of ['42', '#42', 'empresa horizonte', '12.abc.345/01de-35', '12abc34501de35',
    '(11) 98765-4321', '11987654321', '11912345678', 'contato@horizonte.example']) {
    assert.ok(search.includes(term), `índice de pesquisa deveria conter ${term}`);
  }
  assert.doesNotMatch(search, /mac|aplicativo|observação/);
});

void test('aceita o alias opcional de CPF/CNPJ e mantém ausências vazias', () => {
  assert.equal(clientRegistryTaxId({ ...client, taxId: null, cpfCnpj: '12345678901' }), '12345678901');
  assert.equal(clientRegistryTaxId({ ...client, taxId: null, cpfCnpj: null }), '');
});
