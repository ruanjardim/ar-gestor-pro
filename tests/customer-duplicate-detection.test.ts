import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  buildCustomerDuplicateReport,
  customerContactsEquivalent,
  customerNameSimilarity,
  detectCustomerDuplicates,
  normalizeCustomerContact,
  normalizeCustomerName,
  validateCustomerDuplicateResolution,
  type CustomerDuplicateCandidate,
} from '../lib/customer-duplicate-detection.ts';
import {
  CustomerDuplicateLockTimeoutError,
  customerDuplicateLockName,
  runWithCustomerDuplicateLock,
} from '../lib/customer-duplicate-lock.ts';

const base: CustomerDuplicateCandidate = {
  id: 17,
  name: 'João da Silva Santos',
  phone: '(11) 99876-5432',
  phones: ['(11) 3344-5566'],
  whatsapp: '+55 (11) 99876-5432',
};

void test('normaliza nomes, acentos, pontuação e espaços', () => {
  assert.equal(
    normalizeCustomerName('  JOÃO   D’ÁVILA-SILVA '),
    'joao d avila silva',
  );
  assert.equal(customerNameSimilarity('João da Silva', 'joao silva'), 0.98);
  assert.ok(
    customerNameSimilarity('Mariana Albuquerque', 'Mariane Alburquerque') >=
      0.84,
  );
  assert.ok(customerNameSimilarity('Ana Beatriz Souza', 'Ana B Souza') >= 0.84);
});

void test('normaliza máscaras, DDI e variação do nono dígito brasileiro', () => {
  assert.equal(normalizeCustomerContact('+55 (11) 99876-5432'), '11998765432');
  assert.equal(normalizeCustomerContact('0055 11 99876 5432'), '11998765432');
  assert.ok(customerContactsEquivalent('(11) 9876-5432', '+55 11 99876-5432'));
  assert.ok(!customerContactsEquivalent('(11) 99876-5432', '(21) 99876-5432'));
});

void test('classifica nome e contato coincidentes como risco alto', () => {
  const result = detectCustomerDuplicates(
    {
      name: 'Joao da Silva Santos',
      phones: ['11 99876-5432'],
      whatsapp: '',
    },
    [base],
  );

  assert.equal(result.risk, 'high');
  assert.equal(result.requiresResolution, true);
  assert.equal(result.matches[0].id, 17);
  assert.deepEqual(result.matches[0].matchedFields, [
    'name',
    'phone',
    'phone_whatsapp',
  ]);
});

void test('detecta WhatsApp e coincidência cruzada entre telefone e WhatsApp', () => {
  const whatsapp = detectCustomerDuplicates(
    {
      name: 'Cliente Novo',
      phones: [],
      whatsapp: '11 99876-5432',
    },
    [base],
  );
  assert.equal(whatsapp.risk, 'moderate');
  assert.ok(whatsapp.matches[0].matchedFields.includes('whatsapp'));
  assert.ok(whatsapp.matches[0].matchedFields.includes('phone_whatsapp'));

  const cross = detectCustomerDuplicates(
    {
      name: 'Outro Cliente',
      phones: ['11 99876-5432'],
      whatsapp: '',
    },
    [{ ...base, phone: '', phones: [], whatsapp: '11998765432' }],
  );
  assert.equal(cross.risk, 'moderate');
  assert.deepEqual(cross.matches[0].matchedFields, ['phone_whatsapp']);
});

void test('não cria conflito quando telefone e WhatsApp se repetem apenas no próprio rascunho', () => {
  const result = detectCustomerDuplicates(
    {
      name: 'Cliente sem cadastro anterior',
      phones: ['11 99876-5432'],
      whatsapp: '+55 11 99876-5432',
    },
    [],
  );
  assert.equal(result.requiresResolution, false);
  assert.deepEqual(result.matches, []);
});

void test('trata homônimo sem contato e contato compartilhado como risco moderado', () => {
  const homonym = detectCustomerDuplicates(
    {
      name: 'JOÃO DA SILVA SANTOS',
      phones: [],
      whatsapp: '',
    },
    [base],
  );
  assert.equal(homonym.risk, 'moderate');

  const sharedContact = detectCustomerDuplicates(
    {
      name: 'Maria Santos',
      phones: ['11998765432'],
      whatsapp: '',
    },
    [base],
  );
  assert.equal(sharedContact.risk, 'moderate');
});

void test('ignora o próprio cadastro durante edição', () => {
  const result = detectCustomerDuplicates(
    {
      name: base.name,
      phones: [base.phone],
      whatsapp: base.whatsapp,
      excludeClientId: base.id,
    },
    [base],
  );
  assert.equal(result.requiresResolution, false);
  assert.deepEqual(result.matches, []);
});

void test('aceita cadastro incompleto único e mantém similaridade baixa apenas informativa', () => {
  const unique = detectCustomerDuplicates(
    { name: 'Pessoa Única', phones: [], whatsapp: '' },
    [base],
  );
  assert.equal(unique.requiresResolution, false);

  const similar = detectCustomerDuplicates(
    {
      name: 'João Silva Ferreira',
      phones: [],
      whatsapp: '',
    },
    [base],
  );
  assert.equal(similar.requiresResolution, false);
  assert.equal(similar.risk, 'low');
});

void test('exige confirmação, justificativa e a lista atual de conflitos', () => {
  const detection = detectCustomerDuplicates(
    {
      name: base.name,
      phones: [base.phone],
      whatsapp: '',
    },
    [base],
  );

  assert.equal(
    validateCustomerDuplicateResolution(detection, undefined).valid,
    false,
  );
  assert.equal(
    validateCustomerDuplicateResolution(detection, {
      confirmedDistinct: true,
      justification: 'curta',
      conflictIds: [17],
      fingerprint: detection.fingerprint,
    }).valid,
    false,
  );
  assert.equal(
    validateCustomerDuplicateResolution(detection, {
      confirmedDistinct: true,
      justification: 'É outra pessoa da mesma família.',
      conflictIds: [],
      fingerprint: detection.fingerprint,
    }).valid,
    false,
  );
  assert.equal(
    validateCustomerDuplicateResolution(detection, {
      confirmedDistinct: true,
      justification: 'É outra pessoa da mesma família.',
      conflictIds: [17],
      fingerprint: detection.fingerprint,
    }).valid,
    true,
  );
  const updated = detectCustomerDuplicates(
    { name: base.name, phones: [base.phone], whatsapp: '' },
    [{ ...base, phones: ['1133334444'] }],
  );
  assert.equal(updated.risk, 'high');
  assert.notEqual(detection.fingerprint, updated.fingerprint);
  assert.equal(validateCustomerDuplicateResolution(updated, {
    confirmedDistinct: true,
    justification: 'É outra pessoa da mesma família.',
    conflictIds: [17],
    fingerprint: detection.fingerprint,
  }).valid, false);
});

void test('contatos incompletos e números fixos diferentes não geram alertas de telefone', () => {
  assert.equal(normalizeCustomerContact('21 987'), '');
  assert.equal(customerContactsEquivalent('21 987', '21 987'), false);
  assert.equal(customerContactsEquivalent('21 3456-7890', '21 93456-7890'), false);
});

void test('gera relatório por pares sem alterar nem fundir a base', () => {
  const candidates = [
    base,
    { ...base, id: 18, name: 'Joao Silva Santos', phone: '11998765432' },
    {
      ...base,
      id: 19,
      name: 'Cliente Independente',
      phone: '21911112222',
      phones: [],
      whatsapp: '',
    },
  ];
  const snapshot = structuredClone(candidates);
  const report = buildCustomerDuplicateReport(candidates);

  assert.equal(report.length, 1);
  assert.equal(report[0].current.id, 17);
  assert.equal(report[0].conflict.id, 18);
  assert.deepEqual(candidates, snapshot);
});

void test('protege cadastros simultâneos com uma trava isolada por empresa', async () => {
  assert.equal(customerDuplicateLockName(12), 'ar_gestor_duplicate_client_12');
  assert.notEqual(customerDuplicateLockName(12), customerDuplicateLockName(13));
  assert.throws(() => customerDuplicateLockName(0), /Empresa inválida/);

  const events: string[] = [];
  const completed = await runWithCustomerDuplicateLock({
    organizationId: 12,
    acquire: async (name) => {
      events.push(`acquire:${name}`);
      return true;
    },
    release: async (name) => {
      events.push(`release:${name}`);
    },
    callback: async () => {
      events.push('write');
      return 42;
    },
  });
  assert.equal(completed, 42);
  assert.deepEqual(events, [
    'acquire:ar_gestor_duplicate_client_12',
    'write',
    'release:ar_gestor_duplicate_client_12',
  ]);

  let secondWriteRan = false;
  await assert.rejects(
    runWithCustomerDuplicateLock({
      organizationId: 12,
      acquire: async () => false,
      release: async () => undefined,
      callback: async () => {
        secondWriteRan = true;
      },
    }),
    CustomerDuplicateLockTimeoutError,
  );
  assert.equal(secondWriteRan, false);
});

void test('a migração contém apenas alterações aditivas no esquema', () => {
  const migration = readFileSync(
    new URL('../drizzle/0007_orange_korg.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /ADD `whatsapp`/);
  assert.match(migration, /CREATE TABLE `client_duplicate_decisions`/);
  assert.doesNotMatch(migration, /^\s*(UPDATE|DROP|DELETE|TRUNCATE|RENAME)\b/im);
});
