import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clientRegistryPrimaryPhone,
  clientRegistryQuery,
  clientRegistrySearchText,
  compareClientRegistry,
  formatClientRegistryDueDate,
  matchesClientRegistryQuery,
  type ClientRegistryRecord,
} from '../lib/client-registry.ts';

const client: ClientRegistryRecord = {
  id: 42,
  registryCode: 3,
  name: 'Empresa Horizonte',
  phone: '11911112222',
  phones: [{ phone: '11987654321' }, { phone: '1133334444' }],
  whatsapp: '5511912345678',
  email: 'contato@horizonte.example',
  dueDate: '2026-12-18',
};

void test('formata o vencimento sem alterar a data cadastrada', () => {
  assert.equal(formatClientRegistryDueDate(client.dueDate), '18/12/2026');
  assert.equal(formatClientRegistryDueDate('2026-02-30'), '');
});

void test('usa somente o telefone principal na célula cadastral', () => {
  assert.equal(clientRegistryPrimaryPhone(client), '11987654321');
  assert.equal(clientRegistryPrimaryPhone({ ...client, phones: [] }), client.phone);
});

void test('localiza por código cadastral, nome e telefones, preservando o ID interno', () => {
  const index = clientRegistrySearchText(client);
  for (const term of ['#3', '3', 'empresa horizonte', '(11)98765-4321', '11987654321', '+55 (11) 91234-5678', '1133334444']) {
    assert.ok(matchesClientRegistryQuery(client, index, clientRegistryQuery(term)), term);
  }
  for (const term of ['#42', '#33', 'contato@horizonte.example', 'AA:BB:CC:DD:EE:FF']) {
    assert.equal(matchesClientRegistryQuery(client, index, clientRegistryQuery(term)), false, term);
  }
});

void test('a busca avançada encontra detalhes técnicos e observações sem mudar a busca rápida', () => {
  const index = clientRegistrySearchText(client, 'Aplicativo Piloto · MAC AA:BB:CC:DD:EE:FF · Chave ACESSO-42 · Observação Revisão');
  for (const term of ['aplicativo piloto', 'aa:bb:cc:dd:ee:ff', 'acesso-42', 'revisao']) {
    assert.ok(matchesClientRegistryQuery(client, index, clientRegistryQuery(term)), term);
  }
});

void test('ordena ID, nome e telefone nos dois sentidos sem renumerar os registros', () => {
  const first = { ...client, id: 100, registryCode: 2, name: 'Ana', phone: '21988887777', phones: [] };
  const last = { ...client, id: 7, registryCode: 12, name: 'Zeta', phone: '', phones: [] };
  const noCode = { ...client, id: 8, registryCode: null };
  const rows = [last, client, first];
  assert.deepEqual([...rows].sort((a, b) => compareClientRegistry(a, b, 'id-asc')).map(row => row.registryCode), [2, 3, 12]);
  assert.deepEqual([noCode, ...rows].sort((a, b) => compareClientRegistry(a, b, 'id-desc')).map(row => row.registryCode), [12, 3, 2, null]);
  assert.deepEqual([...rows].sort((a, b) => compareClientRegistry(a, b, 'name-asc')).map(row => row.name), ['Ana', 'Empresa Horizonte', 'Zeta']);
  assert.deepEqual([...rows].sort((a, b) => compareClientRegistry(a, b, 'name-desc')).map(row => row.name), ['Zeta', 'Empresa Horizonte', 'Ana']);
  assert.deepEqual([...rows].sort((a, b) => compareClientRegistry(a, b, 'phone-asc')).map(row => row.id), [42, 100, 7]);
  assert.deepEqual([...rows].sort((a, b) => compareClientRegistry(a, b, 'phone-desc')).map(row => row.id), [100, 42, 7]);
  assert.deepEqual(rows.map(row => row.registryCode), [12, 3, 2]);
});
