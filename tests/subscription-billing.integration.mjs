import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { addDaysToDateKey, addMonthsToDateKey, saoPauloDateKey } from '../lib/business-date.ts';
import { accountsBalances, businessIntelligence, cashProjection, executiveFinance, financePeriod, preparedFinance } from '../lib/finance-analytics.ts';
import { financialResult } from '../lib/enterprise-finance.ts';
import { appRecovery, licenseEnd } from '../lib/app-license.ts';
import { collectionLocalTime, collectionMoney } from '../lib/whatsapp-collection-rules.ts';
import { serveBrowserOverHttps } from './fixtures/browser-https.mjs';
import { checkFinanceDocumentBrowser } from './fixtures/finance-document-browser.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const mock = new URL('./fixtures/subscription-whatsapp.mjs', import.meta.url).href;
const testDbUrl = process.env.AR_GESTOR_SUBSCRIPTION_TEST_DB_URL;
const port = Number(process.env.AR_GESTOR_SUBSCRIPTION_TEST_PORT ?? '33621');
const origin = `http://127.0.0.1:${port}`;
const route = '/api/clients/subscription';
const today = saoPauloDateKey();
const password = 'senha-local-nao-utilizada-em-producao';
const credentialsKey = 'chave-sintetica-para-testar-apenas-whatsapp';
const webhookSecret = 'assinatura-webhook-ficticia';

async function request(path, { body, cookie, headers = {} } = {}) {
  const response = await fetch(origin + path, {
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const output = await response.text();
  return { status: response.status, headers: response.headers, body: output.startsWith('{') ? JSON.parse(output) : output };
}

async function logIn(id) {
  const result = await request('/api/auth', { body: { email: `billing-${id}@example.test`, password } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.headers.get('set-cookie').split(';')[0];
}

async function seedLegacy(conn) {
  const directory = new URL('../drizzle/', import.meta.url);
  const files = (await readdir(directory)).filter(file => /^000[0-6]_.+\.sql$/.test(file)).sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, directory), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) if (statement.trim()) await conn.query(statement);
  }
  const salt = randomBytes(16);
  const key = pbkdf2Sync(password, salt, 100_000, 32, 'sha256');
  const passwordHash = `pbkdf2$100000$${salt.toString('base64')}$${key.toString('base64')}`;
  const now = new Date().toISOString();
  for (const id of [11, 12]) {
    await conn.execute('INSERT INTO organizations (id,name,slug,created_at) VALUES (?,?,?,?)', [id, `Empresa ${id}`, `assinaturas-${id}`, now]);
  }
  for (const [id, org, role, finance] of [[11, 11, 'master', 1], [12, 12, 'master', 1], [13, 11, 'member', 0]]) {
    await conn.execute('INSERT INTO users (id,organization_id,name,email,password_hash,role,finance_access,created_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, org, `Operador ${id}`, `billing-${id}@example.test`, passwordHash, role, finance, now]);
  }
  for (const id of [101, 102, 103, 104, 105, 106, 107, 108, 201]) {
    const phone = id === 101 || id === 105 ? `21955550${id}` : '';
    await conn.execute('INSERT INTO clients (id,organization_id,name,phone,observation,due_date,amount,block_status) VALUES (?,?,?,?,?,?,?,?)',
      [id, id === 201 ? 12 : 11, `Cadastro de teste ${id}`, phone, '', today, 30, id === 101 ? 'permanently_blocked' : 'active']);
  }
  for (const [id, clientId, amount, status, transactionDate] of [
    [1001, 101, 30, 'planned', today], [1002, 104, 75, 'realized', today], [1003, 106, 30, 'planned', today],
    [1004, 104, 30, 'planned', addDaysToDateKey(addMonthsToDateKey(today, 1), 1)],
    [1005, 108, 150, 'realized', addDaysToDateKey(today, -1)], [1006, 101, 15, 'planned', today],
  ]) {
    await conn.execute(`INSERT INTO financial_transactions
      (id,organization_id,client_id,created_by,type,category,description,amount,transaction_date,status,settled_date,source,created_at)
      VALUES (?,11,?,11,'income',?,?,?,?,?,?,?,?)`,
    [id, clientId, id === 1006 ? 'Instalação' : 'Mensalidade de cliente', `Movimentação de teste ${id}`,
      amount, transactionDate, status, status === 'realized' ? transactionDate : null,
      id === 1005 ? 'client_initial_payment' : 'manual', now]);
  }
  await conn.execute('UPDATE clients SET last_paid_at = ? WHERE id = 108', [`${addDaysToDateKey(today, -1)}T23:00:00.000Z`]);
}

async function configureMock(conn) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(credentialsKey).digest(), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ phoneNumberId: '999999', businessAccountId: '888888', accessToken: 'token-ficticio' })), cipher.final(), cipher.getAuthTag(),
  ]);
  const secret = `v1.${iv.toString('base64')}.${encrypted.toString('base64')}`;
  await conn.execute("INSERT INTO whatsapp_connections (organization_id,provider,secret_data,status,updated_at) VALUES (11,'meta',?,'connected',?)",
    [secret, new Date().toISOString()]);
  for (const [key, value] of [['whatsappEnabled', 'true'], ['reminderDays', '0'], ['sendLateMessages', 'true']]) {
    await conn.execute('INSERT INTO settings (`key`,value) VALUES (?,?)', [`11:${key}`, value]);
  }
}

void test('assinaturas, Financeiro, auditoria e WhatsApp com MariaDB descartável', {
  skip: !testDbUrl && 'Defina AR_GESTOR_SUBSCRIPTION_TEST_DB_URL com uma instância descartável de teste.',
  timeout: 220_000,
}, async (t) => {
  const url = new URL(testDbUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port && ['', '/'].includes(url.pathname));
  assert.equal(url.search, '');
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const database = `ar_gestor_billing_qa_${randomBytes(8).toString('hex')}`;
  const admin = await mysql.createConnection(url.href);
  const captureDir = await mkdtemp(join(tmpdir(), 'ar-billing-qa-'));
  const captureFile = join(captureDir, 'whatsapp.jsonl');
  let created = false;
  let conn;
  let server;
  let log = '';
  try {
    await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    created = true;
    url.pathname = database;
    conn = await mysql.createConnection(url.href);
    await seedLegacy(conn);
    const [before] = await conn.query('SELECT id, due_date, amount, block_status FROM clients ORDER BY id');
    const env = { ...process.env, DATABASE_URL: url.href, NEXT_TELEMETRY_DISABLED: '1',
      AR_BILLING_CAPTURE_FILE: captureFile, CREDENTIALS_KEY: credentialsKey,
      META_APP_SECRET: webhookSecret, META_APP_ID: '777777', WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'verificacao-local',
      AUTOMATION_SECRET: 'segredo-sintetico-automacao' };
    delete env.WHATSAPP_ORGANIZATION_ID;
    server = spawn(process.execPath, ['--import', mock, 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: repo, env, windowsHide: true,
    });
    for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { log = (log + chunk.toString()).slice(-5000); });
    let ready = false;
    for (let attempt = 0; attempt < 80 && server.exitCode === null; attempt += 1) {
      try {
        const login = await fetch(origin + '/login', { signal: AbortSignal.timeout(800) });
        if (login.ok) { await login.body.cancel(); ready = true; break; }
      } catch { /* aguardando Next.js */ }
      await delay(250);
    }
    assert.ok(ready, log);
    const [owner, other, member] = await Promise.all([logIn(11), logIn(12), logIn(13)]);
    const withOwner = (path, body) => request(path, { cookie: owner, body });
    const readClient = async (id) => {
      const result = await withOwner(`${route}?clientId=${id}`);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    };
    const preview = async (fields) => {
      const result = await withOwner(route, { ...fields, stage: 'preview' });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    };
    const confirmation = (fields, plan, extra = {}) => ({ ...fields, stage: 'commit', previewToken: plan.token, requestId: randomUUID(), ...extra });
    const commit = async (fields, extra = {}) => {
      const result = await withOwner(route, confirmation(fields, await preview(fields), extra));
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    };

    const initial = await withOwner('/api/data');
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.clients.length, 8);
    assert.ok(initial.body.clients.every(client => client.dueDate === today && client.cycle === 'monthly' && client.amount === 30));
    assert.deepEqual((await conn.query('SELECT id, due_date, amount, block_status FROM clients ORDER BY id'))[0], before);
    assert.equal((await conn.query('SELECT COUNT(*) AS count FROM client_subscriptions'))[0][0].count, 0);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const migration = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
      assert.equal(migration.status, 0, migration.stdout + migration.stderr);
    }
    const health = await withOwner('/api/health');
    assert.equal(health.status, 200, JSON.stringify(health.body));
    assert.equal(health.body.checks.subscriptions, true);
    assert.equal((await conn.query("SELECT COUNT(*) AS count FROM app_schema_migrations WHERE name='0009_flexible_subscription_billing'"))[0][0].count, 1);
    assert.equal((await request(`${route}?clientId=101`)).status, 401);
    assert.equal((await request(`${route}?clientId=101`, { cookie: other })).status, 404);
    assert.equal((await request(`${route}?clientId=101`, { cookie: member })).status, 403);
    t.diagnostic('Base anterior preservada, migração idempotente, leitura e permissões verificadas.');

    const first = { clientId: 101, action: 'advance', amount: '190.00', paidOn: today, method: 'pix', months: '7',
      startMode: 'date', startsOn: today, reason: 'Pagamento de sete meses' };
    const sevenMonths = addMonthsToDateKey(today, 7);
    const sixMonths = addMonthsToDateKey(today, 6);
    const automatic = { ...first, dateMode: 'automatic', accessUntil: addDaysToDateKey(sevenMonths, -1), nextDueDate: sevenMonths };
    const firstPlan = await preview(automatic);
    assert.equal(firstPlan.proposal.nextDueDate, sevenMonths);
    assert.deepEqual(firstPlan.pending.map(row => [row.id, row.coveredByPayment]), [[1001, true], [1006, false]]);
    const wrongDates = await withOwner(route, { ...automatic, stage: 'preview', nextDueDate: addDaysToDateKey(sevenMonths, 1) });
    assert.equal(wrongDates.status, 400);
    assert.match(wrongDates.body.error, /próximo vencimento esperado/);
    assert.equal((await withOwner(route, confirmation(automatic, firstPlan))).status, 409);
    const unsafeKeep = await withOwner(route, confirmation(automatic, firstPlan, { chargeDecisions: { 1001: 'keep', 1006: 'keep' } }));
    assert.equal(unsafeKeep.status, 409);
    assert.match(unsafeKeep.body.error, /já coberto pelo pagamento/);
    const firstCommit = confirmation(automatic, firstPlan, { chargeDecisions: { 1001: 'cancel', 1006: 'keep' } });
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => withOwner(route, firstCommit)));
    assert.deepEqual(concurrent.map(result => result.status), Array(8).fill(200), JSON.stringify(concurrent));
    assert.equal(concurrent.filter(result => result.body.repeated === false).length, 1);
    assert.equal(new Set(concurrent.map(result => result.body.eventId)).size, 1);
    assert.equal((await withOwner(route, { ...firstCommit, amount: '199.00' })).status, 409);
    assert.equal((await withOwner(route, { ...first, stage: 'preview' })).status, 409);
    const afterFirst = await readClient(101);
    assert.equal(afterFirst.blockStatus, 'active');
    assert.equal(afterFirst.kind, 'paid');
    assert.equal(afterFirst.cycle, 'monthly');
    assert.equal(afterFirst.nextRegularCycle, 'monthly');
    assert.equal(afterFirst.paidUntil, addDaysToDateKey(sevenMonths, -1));
    assert.deepEqual(afterFirst.activeAdvance, { amount: 190, paidOn: today, months: 7, startsOn: today, paidUntil: afterFirst.paidUntil });
    assert.equal(afterFirst.receipts.filter(row => row.status === 'realized').length, 1);
    assert.equal(afterFirst.receipts.find(row => row.id === 1001).status, 'cancelled');
    assert.equal((await conn.query('SELECT status FROM financial_transactions WHERE id=1001'))[0][0].status, 'planned');
    assert.equal((await withOwner('/api/finance', { action: 'settleTransaction', id: 1001 })).status, 409);
    const [legacyCharge] = await conn.execute(`INSERT INTO financial_transactions
      (organization_id,client_id,created_by,type,category,description,amount,transaction_date,status,source,created_at)
      SELECT organization_id,client_id,created_by,type,category,'Mensalidade planejada antiga',amount,?,status,source,created_at
      FROM financial_transactions WHERE id = 1001`, [today]);
    const coveredSettlement = await withOwner('/api/finance', { action: 'settleTransaction', id: legacyCharge.insertId });
    assert.equal(coveredSettlement.status, 409);
    assert.match(coveredSettlement.body.error, /já tem cobertura paga/);
    assert.equal((await withOwner('/api/data', { action: 'setClientBlock', id: 101, blockStatus: 'temporary_blocked' })).status, 409);
    const year = today.slice(0, 4);
    const financeNow = await withOwner(`/api/finance?scope=year&period=${year}`);
    assert.equal(financeNow.status, 200, JSON.stringify(financeNow.body));
    assert.ok(financeNow.body.accounts.receivable.every(row => row.clientId !== 101 || row.transactionId === 1006 || row.dueDate >= sevenMonths));
    assert.ok(financeNow.body.accounts.receivable.some(row => row.transactionId === 1006 && row.amount === 15));
    assert.ok(financeNow.body.transactions.some(row => row.id === legacyCharge.insertId && row.status === 'planned'));
    assert.equal(financeNow.body.summary.ledger.income, 415);
    const projected = await withOwner(`/api/finance?scope=year&period=${sevenMonths.slice(0, 4)}`);
    assert.deepEqual(projected.body.accounts.receivable.filter(row => row.clientId === 101 && row.source === 'client_due')
      .map(row => [row.dueDate, row.amount]), [[sevenMonths, 30]]);
    const repeatedAdvance = { ...first, startMode: 'append' };
    const duplicatePreview = await preview(repeatedAdvance);
    assert.equal(duplicatePreview.alreadyRecordedReceipts.length, 1);
    const duplicateAttempt = await withOwner(route, confirmation(repeatedAdvance, duplicatePreview, { confirmNewReceipt: true }));
    assert.equal(duplicateAttempt.status, 409);
    assert.match(duplicateAttempt.body.error, /pagamento vinculado/);
    const appended = { ...first, amount: '137', months: 5, startMode: 'append', reason: 'Nova cobertura consecutiva' };
    const appendPlan = await preview(appended);
    assert.equal(appendPlan.proposal.coverage.startsOn, sevenMonths);
    await commit(appended);
    const combinedMonths = addMonthsToDateKey(sevenMonths, 5);
    const appendedClient = await readClient(101);
    assert.equal(appendedClient.dueDate, combinedMonths);
    assert.equal(appendedClient.accessUntil, addDaysToDateKey(combinedMonths, -1));
    assert.deepEqual(appendedClient.upcomingAdvance, {
      amount: 137, paidOn: today, months: 5, startsOn: sevenMonths, paidUntil: appendedClient.accessUntil,
    });
    t.diagnostic('Oito confirmações simultâneas produziram um recebimento. Uma mensalidade coberta ficou fora das contas a receber e a instalação seguiu disponível.');

    await commit({ clientId: 102, action: 'credit', creditKind: 'bonus', unit: 'days', quantity: '10', reason: 'Bônus comercial' });
    const credit = await readClient(102);
    assert.equal(credit.creditDays, 10);
    assert.equal(credit.receipts.length, 0);
    assert.equal(credit.events[0].actorName, 'Operador 11');
    await commit({ clientId: 102, action: 'cycle', cycle: 'fourMonths', reason: 'Ciclo de quatro meses' });
    const fourMonthCycle = await readClient(102);
    assert.equal(fourMonthCycle.cycle, 'fourMonths');
    assert.equal(fourMonthCycle.cycleAmount, 120);
    assert.equal(fourMonthCycle.dueDate, credit.dueDate);
    assert.equal(fourMonthCycle.creditDays, credit.creditDays);
    assert.equal(fourMonthCycle.receipts.length, 0);
    await commit({ clientId: 103, action: 'cycle', cycle: 'semiannual', planName: 'Plano familiar', reason: 'Ciclo acertado' });
    await commit({ clientId: 103, action: 'renew', expectedDueDate: today });
    assert.equal((await readClient(103)).dueDate, sixMonths);
    assert.equal((await readClient(103)).receipts[0].amount, 180);
    for (const [clientId, cycle, start] of [[101, 'monthly', combinedMonths], [103, 'semiannual', sixMonths]]) {
      for (let months = 1; months <= 12; months += 1) {
        const { proposal } = await preview({ ...appended, clientId, months, amount: '29.99' });
        assert.equal(proposal.coverage.startsOn, start);
        assert.equal(proposal.coverage.endsBefore, addMonthsToDateKey(start, months));
        assert.equal(proposal.settings.cycle, cycle);
        assert.equal(proposal.settings.nextRegularCycle, cycle);
        assert.equal(proposal.receipt.amount, 29.99);
        assert.equal(proposal.receipt.months, months);
      }
    }
    for (const months of ['0', '2.5', '13']) {
      const invalid = await withOwner(route, { ...appended, months, stage: 'preview' });
      assert.equal(invalid.status, 400);
      assert.match(invalid.body.error, /entre 1 e 12/);
    }
    const scheduled = { ...appended, clientId: 103, amount: '130', resumeCycle: 'monthly' };
    const scheduledDue = addMonthsToDateKey(sixMonths, 5);
    const schedulePlan = await preview(scheduled);
    assert.equal(schedulePlan.proposal.settings.cycle, 'semiannual');
    assert.equal(schedulePlan.proposal.settings.nextRegularCycle, 'monthly');
    assert.equal(schedulePlan.nextCycleAmount, 30);
    await commit(scheduled);
    const scheduledClient = await readClient(103);
    assert.equal(scheduledClient.cycle, 'semiannual');
    assert.equal(scheduledClient.nextRegularCycle, 'monthly');
    assert.equal(scheduledClient.dueDate, scheduledDue);
    assert.equal(scheduledClient.activeAdvance, null);
    assert.deepEqual(scheduledClient.upcomingAdvance, {
      amount: 130, paidOn: today, months: 5, startsOn: sixMonths, paidUntil: addDaysToDateKey(scheduledDue, -1),
    });
    const [storedSchedules] = await conn.query('SELECT cycle, next_regular_cycle FROM client_subscriptions WHERE client_id = 103');
    assert.deepEqual(storedSchedules[0], { cycle: 'semiannual', next_regular_cycle: 'monthly' });
    const scheduledProjection = await withOwner(`/api/finance?scope=year&period=${scheduledDue.slice(0, 4)}`);
    assert.equal(scheduledProjection.status, 200, JSON.stringify(scheduledProjection.body));
    assert.deepEqual(scheduledProjection.body.accounts.receivable.filter(row => row.clientId === 103)
      .map(row => [row.dueDate, row.amount]), [[scheduledDue, 30]]);
    t.diagnostic('A API aceitou de 1 a 12 meses nos ciclos mensal e semestral. Cinco meses por R$ 130 foram persistidos com ciclo futuro independente.');
    await commit({ clientId: 107, action: 'cycle', cycle: 'annual', reason: 'Ciclo acertado' });
    await commit({ clientId: 107, action: 'renew', expectedDueDate: today });
    const nextYear = addMonthsToDateKey(today, 12);
    assert.equal((await readClient(107)).dueDate, nextYear);
    assert.equal((await readClient(107)).receipts[0].amount, 360);
    await commit({ ...appended, clientId: 107, amount: '300', months: 12, resumeCycle: 'eightMonths',
      reason: 'Desconto no pagamento de doze meses' });
    const annualAdvance = await readClient(107);
    assert.equal(annualAdvance.cycle, 'annual');
    assert.equal(annualAdvance.nextRegularCycle, 'eightMonths');
    assert.equal(annualAdvance.cycleAmount, 240);
    assert.equal(annualAdvance.dueDate, addMonthsToDateKey(nextYear, 12));
    assert.deepEqual(annualAdvance.upcomingAdvance, {
      amount: 300, paidOn: today, months: 12, startsOn: nextYear, paidUntil: addDaysToDateKey(annualAdvance.dueDate, -1),
    });
    const eightMonthProjection = await withOwner(`/api/finance?scope=year&period=${annualAdvance.dueDate.slice(0, 4)}`);
    assert.equal(eightMonthProjection.status, 200, JSON.stringify(eightMonthProjection.body));
    assert.deepEqual(eightMonthProjection.body.accounts.receivable.filter(row => row.clientId === 107)
      .map(row => [row.dueDate, row.amount]), [[annualAdvance.dueDate, 240]]);
    t.diagnostic('O Financeiro projetou o ciclo de oito meses somente após os doze meses pagos.');
    const paidEnd = addMonthsToDateKey(today, 1);
    const customAccessUntil = addDaysToDateKey(paidEnd, 3);
    const customDueDate = addDaysToDateKey(customAccessUntil, 2);
    const customized = { ...first, clientId: 104, amount: '75', months: 1,
      dateMode: 'custom', accessUntil: customAccessUntil, nextDueDate: customDueDate };
    const customPlan = await preview(customized);
    assert.deepEqual(customPlan.pending.map(row => row.id), [1004]);
    assert.equal(customPlan.proposal.coverage.endsBefore, paidEnd);
    assert.equal(customPlan.proposal.accessExtension.endsBefore, addDaysToDateKey(customAccessUntil, 1));
    const customCommit = confirmation(customized, customPlan, { existingReceiptId: 1002, chargeDecisions: { 1004: 'cancel' } });
    const [confirmed, repeated] = await Promise.all([withOwner(route, customCommit), withOwner(route, customCommit)]);
    assert.deepEqual([confirmed.status, repeated.status], [200, 200], JSON.stringify([confirmed.body, repeated.body]));
    assert.equal([confirmed, repeated].filter(result => result.body.repeated).length, 1);
    const customizedClient = await readClient(104);
    assert.equal(customizedClient.receipts.filter(row => row.status === 'realized').length, 1);
    assert.equal(customizedClient.receipts.find(row => row.id === 1004).status, 'cancelled');
    assert.equal(customizedClient.paidUntil, addDaysToDateKey(paidEnd, -1));
    assert.equal(customizedClient.accessUntil, customAccessUntil);
    assert.equal(customizedClient.dueDate, customDueDate);
    assert.equal(customizedClient.events.filter(row => row.coverageKind === 'extension').length, 1);
    const [extension] = customizedClient.events.filter(row => row.coverageKind === 'extension');
    assert.equal(extension.financialTransactionId, null);
    assert.equal(extension.afterState.advanceEventId, confirmed.body.eventId);
    const rescheduled = addDaysToDateKey(today, 12);
    await commit({ clientId: 106, action: 'due', nextDueDate: rescheduled, reason: 'Alteração administrativa' }, { chargeDecisions: { 1003: 'move' } });
    const due = await readClient(106);
    assert.equal(due.dueDate, rescheduled);
    assert.equal(due.receipts.length, 1);
    assert.equal(due.receipts[0].status, 'planned');
    assert.equal(due.receipts[0].transactionDate, rescheduled);
    assert.equal(due.lastPaidAt, null);
    t.diagnostic('Cortesia sem receita, ciclos semestral e anual, vínculo com recebimento existente e reagendamento confirmados.');
    t.diagnostic('Datas conferidas na API. A prorrogação manual revisou a cobrança planejada e registrou um único crédito sem receita.');

    const fiveMonths = addMonthsToDateKey(today, 5);
    const accessUntil = addDaysToDateKey(fiveMonths, -1);
    const bookedOn = addDaysToDateKey(today, -1);
    await commit({ clientId: 108, action: 'due', nextDueDate: fiveMonths, reason: 'Ajuste administrativo do vencimento' });
    const dueOnly = await readClient(108);
    assert.equal(dueOnly.dueDate, fiveMonths);
    assert.equal(dueOnly.paidUntil, null);
    assert.equal(dueOnly.accessUntil, null);
    assert.equal(dueOnly.activeAdvance, null);
    assert.equal(dueOnly.lastPayment.amount, 150);
    assert.equal(dueOnly.lastPayment.paidOn, bookedOn);
    const reconcile = { ...first, clientId: 108, amount: '150', months: 5,
      dateMode: 'automatic', accessUntil, nextDueDate: fiveMonths, resumeCycle: 'monthly' };
    const reconciliationPlan = await preview(reconcile);
    assert.deepEqual(reconciliationPlan.matchingReceipts.map(row => [row.id, row.transactionDate]), [[1005, bookedOn]]);
    const ignoredMatch = await withOwner(route, confirmation(reconcile, reconciliationPlan));
    assert.equal(ignoredMatch.status, 409);
    assert.match(ignoredMatch.body.error, /já foi lançado no Financeiro/);
    const beforeReconciliation = (await withOwner(`/api/finance?scope=year&period=${year}`)).body.summary.ledger.income;
    const reconciliation = confirmation(reconcile, reconciliationPlan, { existingReceiptId: 1005 });
    assert.equal((await withOwner(route, reconciliation)).status, 200);
    assert.equal((await withOwner(route, reconciliation)).body.repeated, true);
    const paidClient = await readClient(108);
    assert.deepEqual((await readClient(108)).activeAdvance, paidClient.activeAdvance);
    assert.equal(paidClient.paidUntil, accessUntil);
    assert.equal(paidClient.accessUntil, accessUntil);
    assert.equal(paidClient.cycle, 'monthly');
    assert.equal(paidClient.nextRegularCycle, 'monthly');
    assert.equal(paidClient.blockStatus, 'active');
    assert.deepEqual(paidClient.activeAdvance, { amount: 150, paidOn: today, months: 5, startsOn: today, paidUntil: accessUntil });
    assert.deepEqual(paidClient.lastPayment, { amount: 150, paidOn: today });
    assert.equal(paidClient.events[0].financialTransactionId, 1005);
    assert.equal(paidClient.events[0].afterState.receipt.bookedOn, bookedOn);
    assert.equal(paidClient.receipts.filter(row => row.status === 'realized').length, 1);
    assert.equal(paidClient.receipts[0].settledDate, bookedOn);
    assert.equal((await withOwner(`/api/finance?scope=year&period=${year}`)).body.summary.ledger.income, beforeReconciliation);
    assert.equal((await withOwner('/api/data')).body.clients.find(row => row.id === 108).coverage.advancePaid, true);
    const repeatNearDate = { ...first, clientId: 108, amount: '150', months: 1, paidOn: bookedOn, startMode: 'append' };
    const repeatPlan = await preview(repeatNearDate);
    assert.deepEqual(repeatPlan.alreadyRecordedReceipts.map(row => row.id), [1005]);
    assert.equal((await withOwner(route, confirmation(repeatNearDate, repeatPlan, { confirmNewReceipt: true }))).status, 409);
    t.diagnostic('Reprodução da assinatura mensal de cinco meses. A baixa do dia anterior foi vinculada, a cobertura persistiu e a receita permaneceu com um lançamento.');

    const enrollment = {
      action: 'createClient', name: 'Aurora Ferreira de Barros', observation: 'Instalação teste', amount: '30', dueDate: fiveMonths,
      phones: [{ label: 'Principal', phone: '22977778901' }],
      devices: [{ tv: 'Samsung', app: 'Fun Play', location: 'Sala', macAddress: '02:00:00:00:00:01' }],
      registration: { requestId: randomUUID(), subscription: { planName: 'Plano família', cycle: 'eightMonths' },
        payment: { amount: '130,00', paidOn: today, method: 'pix', months: 5, startsOn: today, reason: 'Valor negociado' } },
    };
    const wrongDue = await withOwner('/api/data', { ...enrollment, dueDate: accessUntil });
    assert.equal(wrongDue.status, 400, JSON.stringify(wrongDue.body));
    assert.equal((await conn.query('SELECT id FROM clients WHERE name = ?', [enrollment.name]))[0].length, 0);
    assert.equal((await request('/api/data', { cookie: member, body: enrollment })).status, 403);

    const registrations = await Promise.all(Array.from({ length: 3 }, () => withOwner('/api/data', enrollment)));
    assert.ok(registrations.every(result => result.status === 200), JSON.stringify(registrations));
    const enrollmentId = registrations[0].body.id;
    assert.ok(registrations.every(result => result.body.id === enrollmentId));
    assert.equal(registrations.filter(result => result.body.repeated).length, 2);
    const enrolled = await readClient(enrollmentId);
    assert.equal(enrolled.planName, 'Plano família');
    assert.equal(enrolled.cycle, 'eightMonths');
    assert.equal(enrolled.cycleAmount, 240);
    assert.equal(enrolled.dueDate, fiveMonths);
    assert.deepEqual(enrolled.activeAdvance, { amount: 130, paidOn: today, months: 5, startsOn: today, paidUntil: accessUntil });
    assert.deepEqual(enrolled.receipts.map(row => [row.status, row.amount]), [['realized', 130]]);
    const savedClient = (await withOwner('/api/data')).body.clients.find(row => row.id === enrollmentId);
    assert.equal(savedClient.phones[0].phone.replace(/\D/g, ''), '22977778901');
    assert.equal(savedClient.devices[0].macAddress, '02:00:00:00:00:01');
    const futureEnrollmentFinance = await withOwner(`/api/finance?scope=year&period=${fiveMonths.slice(0, 4)}`);
    assert.deepEqual(futureEnrollmentFinance.body.accounts.receivable.filter(row => row.clientId === enrollmentId)
      .map(row => [row.dueDate, row.amount]), [[fiveMonths, 240]]);
    const alteredRetry = await withOwner('/api/data', { ...enrollment, observation: 'Outro texto com a mesma confirmação' });
    assert.equal(alteredRetry.status, 409);

    const unpaid = await withOwner('/api/data', {
      action: 'createClient', name: 'Bento do Vale Sampaio', amount: '30', dueDate: fiveMonths,
      registration: { requestId: randomUUID(), subscription: { cycle: 'custom', nextRegularCycle: 'fourMonths' } },
    });
    assert.equal(unpaid.status, 200, JSON.stringify(unpaid.body));
    const unpaidDetails = await readClient(unpaid.body.id);
    assert.equal(unpaidDetails.cycle, 'custom');
    assert.equal(unpaidDetails.nextRegularCycle, 'fourMonths');
    assert.equal(unpaidDetails.dueDate, fiveMonths);
    assert.equal(unpaidDetails.lastPaidAt, null);
    assert.deepEqual(unpaidDetails.receipts, []);
    t.diagnostic('Cadastro salvou contatos, dispositivos, assinatura e pagamento juntos. Reenvios não duplicaram o cliente ou o recebimento.');

    const firstPaidEnd = addMonthsToDateKey(today, 4);
    const firstAccess = addDaysToDateKey(firstPaidEnd, 1);
    const firstDueWithBenefit = addDaysToDateKey(firstAccess, 8);
    const registrationWithBenefit = {
      action: 'createClient', name: 'Cecília Moreira Diniz', amount: '30', dueDate: firstDueWithBenefit,
      registration: { requestId: randomUUID(), subscription: { planName: 'Plano inicial', cycle: 'fourMonths', nextRegularCycle: 'monthly' },
        payment: { mode: 'first', amount: '110', paidOn: today, method: 'pix', startsOn: today, accessUntil: firstAccess },
        benefit: { creditKind: 'courtesy', unit: 'days', quantity: '7', reason: 'Cortesia após o período inicial' } },
    };
    const fullRegistration = await withOwner('/api/data', registrationWithBenefit);
    assert.equal(fullRegistration.status, 200, JSON.stringify(fullRegistration.body));
    const fullId = fullRegistration.body.id;
    assert.equal((await withOwner('/api/data', registrationWithBenefit)).body.repeated, true);
    const fullDetails = await readClient(fullId);
    assert.equal(fullDetails.cycle, 'fourMonths');
    assert.equal(fullDetails.nextRegularCycle, 'monthly');
    assert.equal(fullDetails.dueDate, firstDueWithBenefit);
    assert.equal(fullDetails.paidUntil, addDaysToDateKey(firstPaidEnd, -1));
    assert.equal(fullDetails.accessUntil, addDaysToDateKey(firstDueWithBenefit, -1));
    assert.equal(fullDetails.activeAdvance, null);
    assert.equal(fullDetails.grantedCredits, 2);
    assert.equal(fullDetails.creditDays, 9);
    assert.deepEqual(fullDetails.lastPayment, { amount: 110, paidOn: today });
    assert.deepEqual(fullDetails.receipts.map(row => row.amount), [110]);
    assert.deepEqual(fullDetails.events.map(row => row.action), ['credit', 'credit', 'initial_payment']);
    const protectedProjection = await withOwner(`/api/finance?scope=year&period=${firstDueWithBenefit.slice(0, 4)}`);
    assert.deepEqual(protectedProjection.body.accounts.receivable.filter(row => row.clientId === fullId)
      .map(row => [row.dueDate, row.amount]), [[firstDueWithBenefit, 30]]);
    const initialReceiptRetry = await preview({ ...first, clientId: fullId, amount: '110', startMode: 'append' });
    assert.deepEqual(initialReceiptRetry.alreadyRecordedReceipts.map(row => row.id), [fullDetails.receipts[0].id]);
    const courtesyOnly = { action: 'createClient', name: 'Otávio Leme de Abreu', amount: '30', dueDate: addDaysToDateKey(today, 7),
      registration: { requestId: randomUUID(), benefit: { startsOn: today, creditKind: 'courtesy', unit: 'days', quantity: '7', reason: 'Demonstração' } } };
    assert.equal((await request('/api/data', { cookie: member, body: courtesyOnly })).status, 403);
    const courtesyRegistration = await withOwner('/api/data', courtesyOnly);
    assert.equal(courtesyRegistration.status, 200, JSON.stringify(courtesyRegistration.body));
    const courtesyDetails = await readClient(courtesyRegistration.body.id);
    assert.equal(courtesyDetails.kind, 'courtesy');
    assert.equal(courtesyDetails.accessUntil, addDaysToDateKey(today, 6));
    assert.deepEqual(courtesyDetails.receipts, []);
    t.diagnostic('O cadastro confirmou primeiro recebimento, extensão, cortesia e periodicidade futura, com uma única receita.');

    await t.test('livro Enterprise preserva o principal, saldos e isolamento em operações concorrentes', async () => {
      const path = '/api/finance/enterprise';
      const initial = await withOwner(path);
      assert.equal(initial.status, 200, JSON.stringify(initial.body));
      assert.equal((await request(path, { cookie: member })).status, 403);
      const read = async (cookie = owner) => {
        const result = await request(path, { cookie });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.body;
      };
      const send = (action, fields, cookie = owner, requestId = randomUUID()) =>
        request(path, { cookie, body: { action, requestId, ...fields } });
      const save = async (action, fields, cookie = owner) => {
        const result = await send(action, fields, cookie);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.body;
      };
      const baseline = preparedFinance(initial.body);
      assert.ok(baseline.titles.some(row => row.subscription && row.status === 'settled'));
      assert.equal(baseline.titles.filter(row => row.clientId === 101 && row.openCents > 0 && row.dueDate === combinedMonths).length, 1);
      assert.ok(!baseline.titles.some(row => row.clientId === 101 && row.subscription && row.openCents > 0 && row.dueDate < combinedMonths));
      await save('account', { name: 'Banco QA', kind: 'bank', amount: '1000,01', transactionDate: today });
      await save('account', { name: 'Caixa QA', kind: 'cash', amount: '0', transactionDate: today });
      await save('account', { name: 'Banco isolado', kind: 'bank', amount: '999', transactionDate: today }, other);
      const [catalog, isolated] = await Promise.all([read(), read(other)]);
      const bank = catalog.accounts.find(row => row.name === 'Banco QA').id;
      const cash = catalog.accounts.find(row => row.name === 'Caixa QA').id;
      const foreign = isolated.accounts.find(row => row.name === 'Banco isolado').id;
      const transfer = { fromAccountId: bank, toAccountId: cash, amount: '200,10', transactionDate: today, description: 'Transferência QA' };
      const key = randomUUID();
      const repeats = await Promise.all([send('transfer', transfer, owner, key), send('transfer', transfer, owner, key)]);
      assert.deepEqual(repeats.map(row => row.status), [200, 200]);
      assert.deepEqual(repeats.map(row => row.body.replayed).sort((a, b) => Number(a) - Number(b)), [false, true]);
      assert.equal((await send('transfer', { ...transfer, amount: '10' }, owner, key)).status, 409);
      assert.equal((await send('transfer', { ...transfer, toAccountId: foreign })).status, 400);
      let data = await read();
      let model = preparedFinance(data);
      assert.equal(data.entries.filter(row => row.type === 'transfer').length, 2);
      assert.equal(accountsBalances(model.cash, today).get(bank), 79991);
      assert.equal(accountsBalances(model.cash, today).get(cash), 20010);
      assert.deepEqual(financialResult(model.cash), financialResult(baseline.cash));

      assert.equal((await send('archiveAccount', { id: foreign })).status, 400);
      assert.equal((await send('archiveAccount', { id: 0 })).status, 400);
      await save('archiveAccount', { id: bank });
      const archived = await read();
      assert.ok(archived.accounts.find(row => row.id === bank).archivedAt);
      assert.deepEqual(archived.entries, data.entries);
      assert.equal(accountsBalances(preparedFinance(archived).cash, today).get(bank), 79991);
      assert.equal((await send('transfer', transfer)).status, 409);
      assert.equal((await send('transfer', { ...transfer, fromAccountId: cash, toAccountId: bank })).status, 409);
      await save('restoreAccount', { id: bank });
      const restored = await read();
      assert.equal(restored.accounts.find(row => row.id === bank).archivedAt, null);
      assert.deepEqual(restored.entries, data.entries);

      assert.equal((await send('deleteAccount', { id: 0 })).status, 400);
      assert.equal((await send('deleteAccount', { id: foreign })).status, 400);
      const protectedAccount = await send('deleteAccount', { id: bank });
      assert.equal(protectedAccount.status, 409);
      assert.match(protectedAccount.body.error, /lançamentos vinculados/);
      for (const archiveFirst of [false, true]) {
        const name = archiveFirst ? 'Conta arquivada sem lançamentos QA' : 'Conta ativa sem lançamentos QA';
        await save('account', { name, kind: 'bank', transactionDate: today });
        const id = (await read()).accounts.find(row => row.name === name).id;
        if (archiveFirst) await save('archiveAccount', { id });
        const requestId = randomUUID();
        const deletion = await send('deleteAccount', { id }, owner, requestId);
        assert.equal(deletion.status, 200);
        assert.equal(deletion.body.replayed, false);
        const retry = await send('deleteAccount', { id }, owner, requestId);
        assert.equal(retry.status, 200);
        assert.equal(retry.body.replayed, true);
        const afterDeletion = await read();
        assert.ok(!afterDeletion.accounts.some(row => row.id === id));
        assert.deepEqual(afterDeletion.entries, data.entries);
      }

      await save('classification', { kind: 'category', type: 'expense', name: 'Tecnologia' });
      await save('classification', { kind: 'cost_center', name: 'Operações' });
      await save('classification', { kind: 'supplier', name: 'Fornecedor QA', reference: 'financeiro@example.test' });
      const classification = (await read()).classifications;
      const parentId = classification.find(row => row.name === 'Tecnologia').id;
      const costCenterId = classification.find(row => row.kind === 'cost_center').id;
      const supplierId = classification.find(row => row.kind === 'supplier').id;
      await save('classification', { kind: 'category', type: 'expense', name: 'Software', parentId });
      const categoryId = (await read()).classifications.find(row => row.name === 'Software').id;

      await save('schedule', { type: 'expense', description: 'Software QA', amount: '100,01', categoryId, costCenterId, supplierId,
        issueDate: today, competenceDate: addDaysToDateKey(today, -1), transactionDate: today });
      const initialTitle = preparedFinance(await read()).titles.find(row => row.description === 'Software QA');
      const id = initialTitle.entry.id;
      const partial = { id, principal: '60', interest: '1,13', penalty: '0,20', discount: '1,33', transactionDate: today, accountId: bank };
      await save('settle', partial);
      data = await read();
      model = preparedFinance(data);
      assert.equal(model.titles.find(row => row.entry?.id === id).openCents, 4001);
      assert.equal(model.titles.find(row => row.entry?.id === id).status, 'partial');
      const first = data.entries.find(row => row.details?.obligationId === id);
      assert.equal(first.amount, 60);
      assert.equal(first.details.categoryId, categoryId);
      assert.equal((await withOwner('/api/finance', { action: 'deleteTransaction', id })).status, 409);
      assert.equal((await send('settle', partial, other)).status, 404);
      const simultaneous = await Promise.all(Array.from({ length: 2 }, () => send('settle', {
        id, principal: '40,01', transactionDate: today, accountId: bank,
      })));
      assert.deepEqual(simultaneous.map(row => row.status).sort((a, b) => a - b), [200, 409]);
      const afterSettlement = preparedFinance(await read());
      assert.equal(afterSettlement.titles.find(row => row.entry?.id === id).status, 'settled');
      assert.equal(accountsBalances(afterSettlement.cash, today).get(bank), 69990);
      await save('reverse', { id: first.id, transactionDate: today, reason: 'Estorno confirmado pelo fornecedor' });
      assert.equal((await send('reverse', { id: first.id, transactionDate: today, reason: 'Repetição' })).status, 409);
      await save('reconcile', { id: first.id, transactionDate: today, reference: 'Extrato QA' });
      const file = { id, name: 'comprovante.pdf', bytes: Buffer.from('%PDF-1.7\ncomprovante QA\n').toString('base64') };
      await save('attach', file);
      await save('attach', file);
      assert.equal((await send('attach', { ...file, bytes: Buffer.from('formato indevido').toString('base64') })).status, 400);
      data = await read();
      model = preparedFinance(data);
      assert.equal(model.titles.find(row => row.entry?.id === id).openCents, 6000);
      assert.equal(accountsBalances(model.cash, today).get(bank), 75990);
      assert.equal(financialResult(model.cash).expense - financialResult(baseline.cash).expense, 4001);
      assert.equal(financialResult(model.accrual).expense - financialResult(baseline.accrual).expense, 10001);
      assert.equal(data.entries.find(row => row.id === first.id).details.reconciliationReference, 'Extrato QA');
      assert.ok(data.history.some(row => row.action === 'reverse' && row.detail.includes('Estorno confirmado')));
      const files = data.receipts.filter(row => row.transactionId === id);
      assert.equal(files.length, 1);
      const receipt = await request(path + '?receipt=' + files[0].id, { cookie: owner });
      assert.equal(receipt.status, 200);
      assert.match(receipt.headers.get('content-disposition'), /attachment/);
      assert.equal((await request(path + '?receipt=' + files[0].id, { cookie: other })).status, 404);
      assert.ok(!(await read(other)).entries.some(row => row.id === id));
      assert.equal((await send('cancel', { id, reason: 'Ainda tem baixas' })).status, 409);

      await save('schedule', { type: 'income', description: 'Recebível parcelado QA', amount: '100,01', category: 'Serviço',
        issueDate: today, competenceDate: today, transactionDate: today, schedule: 'installments', count: 3, interval: 1 });
      const allTitles = preparedFinance(await read()).titles;
      const installments = allTitles.filter(row => row.description.startsWith('Recebível parcelado QA'));
      assert.equal(installments.length, 3);
      assert.equal(installments.reduce((sum, row) => sum + row.cents, 0), 10001);
      await save('cancel', { id: installments[0].entry.id, reason: 'Ocorrência anulada com justificativa' });
      assert.equal(preparedFinance(await read()).titles.find(row => row.id === installments[0].id).status, 'cancelled');
      const transferId = data.entries.find(row => row.type === 'transfer').id;
      await save('reverse', { id: transferId, transactionDate: today, reason: 'Transferência devolvida' });
      const reversedTransfer = preparedFinance(await read());
      assert.equal(accountsBalances(reversedTransfer.cash, today).get(cash), 0);
      assert.equal(accountsBalances(reversedTransfer.cash, today).get(bank), 96000);
      assert.deepEqual(financialResult(reversedTransfer.cash), financialResult(model.cash));
    });

    await t.test('licenças por dispositivo usam o livro financeiro sem interferir na mensalidade', async () => {
      const finance = '/api/finance/enterprise';
      const adminAction = async (action, fields, cookie = owner) => {
        return request(finance, { cookie, body: { action, requestId: randomUUID(), ...fields } });
      };
      const read = async (path, cookie = owner) => {
        const result = await request(path, { cookie });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.body;
      };
      const newAccount = await adminAction('account', { name: 'Banco dos aplicativos', kind: 'bank', amount: '0', transactionDate: today });
      assert.equal(newAccount.status, 200, JSON.stringify(newAccount.body));
      const before = await read(finance);
      const accountId = before.accounts.find(row => row.name === 'Banco dos aplicativos').id;
      const existingDevice = { tv: 'LG', app: 'Aplicativo antigo', macAddress: '', device: 'legado', location: 'Sala' };
      const legacy = await withOwner('/api/data', { action: 'createClient', name: 'Cliente antigo de aplicativos QA',
        dueDate: addDaysToDateKey(today, 19), amount: '30', devices: [existingDevice] });
      assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
      const legacyBefore = (await read('/api/data')).clients.find(row => row.id === legacy.body.id);
      assert.equal(legacyBefore.devices[0].license, undefined);
      const unchanged = { action: 'updateClient', id: legacyBefore.id, name: legacyBefore.name, amount: legacyBefore.amount,
        dueDate: legacyBefore.dueDate, devices: [{ ...legacyBefore.devices[0], location: 'Recepção' }] };
      assert.equal((await withOwner('/api/data', unchanged)).status, 200);
      const legacyAfter = (await read('/api/data')).clients.find(row => row.id === legacyBefore.id);
      assert.deepEqual([legacyAfter.devices[0].id, legacyAfter.devices[0].license], [legacyBefore.devices[0].id, undefined]);

      const daySoon = addDaysToDateKey(today, 4);
      const expired = addDaysToDateKey(today, -1);
      const starts = addMonthsToDateKey(daySoon, -12);
      const draft = (overrides = {}) => ({
        action: 'configure', requestId: randomUUID(), expectedId: null, mode: 'paid', status: 'pending',
        amount: '12,00', activatedOn: today, expiresOn: licenseEnd(today), dueOn: today,
        accountId: String(accountId), paidOn: today, paymentMethod: 'pix', ...overrides,
      });
      const payload = { action: 'createClient', name: 'Licenças independentes QA', dueDate: addDaysToDateKey(today, 23), amount: '31',
        registration: { requestId: randomUUID(), subscription: { cycle: 'monthly', nextRegularCycle: 'monthly' } },
        devices: [
          { id: null, app: 'Pago QA', tv: 'LG', location: 'Sala', appBilling: draft({ status: 'paid', activatedOn: starts, expiresOn: daySoon }) },
          { id: null, app: 'Pendente QA', tv: 'Samsung', location: 'Quarto', appBilling: draft({ amount: '10,00' }) },
          { id: null, app: 'Isento QA', tv: 'TCL', appBilling: draft({ mode: 'exempt', activatedOn: addMonthsToDateKey(expired, -12), expiresOn: expired }) },
        ],
      };
      const created = await Promise.all([withOwner('/api/data', payload), withOwner('/api/data', payload)]);
      assert.ok(created.every(item => item.status === 200), JSON.stringify(created));
      const clientId = created[0].body.id;
      assert.equal(created[1].body.id, clientId);
      assert.equal(created.filter(row => row.body.repeated === true).length, 1);
      const loaded = async () => (await read('/api/data')).clients.find(row => row.id === clientId);
      const client = await loaded();
      assert.deepEqual(client.devices.map(row => [row.license.status, row.license.amountCents]), [['paid', 1200], ['pending', 1000], ['exempt', 0]]);
      assert.equal(client.devices[0].license.accountId, accountId);
      assert.equal(client.devices[2].license.titleId, null);
      const due = client.devices[1].license.titleId;
      const appsOnly = row => row.clientId === clientId && row.source === 'finance_app_license';
      const edit = { action: 'updateClient', id: client.id, name: client.name, amount: client.amount,
        dueDate: client.dueDate, devices: client.devices.map(({ license: _license, ...row }) => row) };
      assert.equal((await withOwner('/api/data', edit)).status, 200);
      assert.deepEqual((await loaded()).devices.map(row => row.id), client.devices.map(row => row.id));
      let data = await read(finance);
      assert.equal(data.entries.filter(appsOnly).length, 2);
      assert.equal(accountsBalances(preparedFinance(data).cash, today).get(accountId), 1200);
      const monthly = (await read(route + '?clientId=' + clientId));
      assert.equal(monthly.dueDate, payload.dueDate);
      assert.deepEqual(monthly.receipts, []);
      assert.deepEqual(data.subscriptionDues.filter(row => row.clientId === clientId).map(row => row.amount), [31]);

      const alerts = (await read('/api/billing-notifications')).appLicenses.filter(row => row.clientId === clientId);
      assert.deepEqual(alerts.map(row => [row.app, row.expired]), [['Isento QA', true], ['Pago QA', false]]);
      assert.ok(!(await read('/api/billing-notifications', other)).appLicenses.some(row => row.clientId === clientId));
      assert.equal((await adminAction('settle', { id: due, principal: '10', transactionDate: today, accountId, paymentMethod: 'pix' }, other)).status, 404);
      const proposed = edit.devices.map((row, index) => index === 1 ? { ...row, appBilling: draft({
        action: 'receive', expectedId: client.devices[1].license.id, amount: '10,00', status: 'paid',
      }) } : row);
      assert.equal((await request('/api/data', { cookie: member, body: { ...edit, devices: proposed } })).status, 403);
      const paid = await adminAction('settle', { id: due, principal: '10', accountId, transactionDate: today, paymentMethod: 'card' });
      assert.equal(paid.status, 200, JSON.stringify(paid.body));
      const afterPayment = await loaded();
      assert.equal(afterPayment.devices[1].license.status, 'paid');
      assert.equal(afterPayment.devices[1].license.paymentMethod, 'card');
      data = await read(finance);
      assert.equal(accountsBalances(preparedFinance(data).cash, today).get(accountId), 2200);
      const received = data.entries.find(row => row.details?.obligationId === due);
      assert.equal((await adminAction('reverse', { id: received.id, transactionDate: today, reason: 'Estorno QA de aplicativo' })).status, 200);
      assert.equal((await loaded()).devices[1].license.status, 'pending');

      const renew = { ...edit, devices: edit.devices.map((row, index) => index === 0 ? { ...row, appBilling: draft({
        action: 'renew', expectedId: client.devices[0].license.id, activatedOn: daySoon, expiresOn: licenseEnd(daySoon),
        dueOn: daySoon, amount: '13,00',
      }) } : row) };
      const renewed = await withOwner('/api/data', renew);
      assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
      assert.equal((await withOwner('/api/data', renew)).status, 200);
      const newLicense = (await loaded()).devices[0].license;
      assert.equal(newLicense.expiresOn, licenseEnd(daySoon));
      assert.equal(newLicense.openCents, 1300);
      assert.equal((await adminAction('cancel', { id: newLicense.titleId, reason: 'Renovação cancelada no teste QA' })).status, 200);
      assert.equal((await loaded()).devices[0].license.status, 'cancelled');

      for (const [type, amount, description] of [['investment', '150', 'Painel já contabilizado QA'], ['expense', '2', 'Suporte QA']]) {
        assert.equal((await adminAction('postMovement', {
          type, amount, description, issueDate: today, competenceDate: today, transactionDate: today, category: 'Anterior',
        })).status, 200);
      }
      data = await read(finance);
      const existing = data.entries.find(row => row.description === 'Painel já contabilizado QA');
      const support = data.entries.find(row => row.description === 'Suporte QA');
      assert.equal((await adminAction('linkAppExpense', { id: existing.id, purpose: 'investment' })).status, 200);
      assert.equal((await adminAction('linkAppExpense', { id: existing.id, purpose: 'investment' })).status, 200);
      assert.equal((await adminAction('linkAppExpense', { id: support.id, purpose: 'cost' })).status, 200);
      data = await read(finance);
      const model = preparedFinance(data);
      const recovery = appRecovery(data, model.cash, model.titles, model.names);
      assert.deepEqual([recovery.investment, recovery.received, recovery.pending, recovery.costs, recovery.recovered, recovery.remaining, recovery.result],
        [15000, 1200, 1000, 200, 1000, 14000, -14000]);
      assert.equal(accountsBalances(model.cash, today).get(accountId), 1200);
      assert.equal(data.entries.filter(appsOnly).length, 3);
      assert.equal(data.entries.filter(row => row.description === existing.description).length, 1);
    });

    await t.test('cobranças oficiais conferem pagamento, consentimento, duplicidade e webhooks', async () => {
      const path = '/api/whatsapp/collections';
      const webhook = '/api/whatsapp/webhook';
      const run = () => request('/api/automation', { body: {}, headers: { 'x-ar-automation-secret': env.AUTOMATION_SECRET } });
      const read = async () => (await readFile(captureFile, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      const statusFor = (id, kind, due = null) => conn.execute(
        'SELECT state FROM whatsapp_collection_messages WHERE client_id=? AND kind=? AND (? IS NULL OR due_date=?) ORDER BY id DESC LIMIT 1',
        [id, kind, due, due],
      )
        .then(([rows]) => rows[0]?.state);
      const waitFor = async (check, expected) => {
        for (let index = 0; index < 22; index++) {
          const result = await check();
          if (result === expected) return;
          await delay(150);
        }
        assert.equal(await check(), expected);
      };
      const before = new Date(Date.now() - 86_400_000).toISOString();
      const localTime = collectionLocalTime(new Date()).slice(11);
      const currency = value => collectionMoney(value).replace(/\s+/g, ' ');
      await configureMock(conn);
      assert.equal((await run()).status, 200);
      assert.deepEqual(await read(), []);
      assert.equal((await request(path, { cookie: member })).status, 403);
      assert.equal((await request(path + '?clientId=105', { cookie: other })).status, 404);
      assert.equal((await withOwner('/api/whatsapp', { action: 'getQr' })).status, 410);
      assert.equal((await request(webhook + '?hub.mode=subscribe&hub.verify_token=verificacao-local&hub.challenge=123456')).body, '123456');
      const verified = await withOwner(path, { action: 'verify' });
      assert.equal(verified.status, 200, JSON.stringify(verified.body));
      const summary = (await withOwner(path)).body;
      assert.equal(summary.settings.enabled, false);
      assert.equal(summary.settings.approved.length, 7);
      const rules = summary.settings.rules;
      for (const rule of Object.values(rules)) { rule.time = localTime; rule.enabled = false; }
      rules.due0.enabled = true;
      rules.payment.enabled = true;
      assert.equal((await withOwner(path, { action: 'saveRules', enabled: true, rules })).status, 200);
      await conn.execute('UPDATE whatsapp_collection_settings SET enabled_at=? WHERE organization_id=11', [before]);
      await conn.execute("UPDATE clients SET whatsapp='(21) 95555-0105' WHERE id=105");
      assert.equal((await withOwner(path, { action: 'sendReminder', clientId: 105 })).status, 409);
      assert.equal((await withOwner(path, { action: 'grant', clientId: 105, phone: '+5521955550105', automatic: true, evidence: 'Aceite de avisos no atendimento QA.' })).status, 200);
      await conn.execute('UPDATE whatsapp_collection_contacts SET consent_at=?,automatic_since=? WHERE client_id=105', [before, before]);

      const runs = await Promise.all([run(), run(), run()]);
      assert.ok(runs.every(result => result.status === 200), JSON.stringify(runs));
      assert.equal(runs.reduce((sum, result) => sum + (result.body.whatsapp.accepted ?? 0), 0), 1, JSON.stringify(runs));
      const [sent] = await read();
      assert.equal(sent.payload.to, '5521955550105');
      assert.equal(sent.payload.template.name, 'ar_assinatura_d0_v1');
      assert.equal(await statusFor(105, 'due0'), 'accepted');
      assert.equal((await withOwner(path, { action: 'sendReminder', clientId: 105 })).status, 409);
      const seconds = () => String(Math.floor(Date.now() / 1000));
      const signed = (value, sender = '999999') => {
        const body = { object: 'whatsapp_business_account', entry: [{ id: '888888', changes: [{ field: 'messages',
          value: { ...value, metadata: { phone_number_id: sender } } }] }] };
        const signature = 'sha256=' + createHmac('sha256', webhookSecret).update(JSON.stringify(body)).digest('hex');
        return request(webhook, { body, headers: { 'x-hub-signature-256': signature } });
      };
      const callback = { id: sent.id, status: 'delivered', timestamp: seconds(), biz_opaque_callback_data: sent.payload.biz_opaque_callback_data };
      assert.equal((await request(webhook, { body: {}, headers: { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) } })).status, 401);
      assert.equal((await signed({ statuses: [callback] }, '999998')).status, 200);
      assert.equal(await statusFor(105, 'due0'), 'accepted');
      assert.equal((await signed({ statuses: [callback, { ...callback, status: 'sent' }, callback] })).status, 200);
      assert.equal(await statusFor(105, 'due0'), 'delivered');
      const stop = { from: '5521955550105', type: 'text', text: { body: 'SAIR' }, timestamp: seconds() };
      assert.equal((await signed({ messages: [stop, stop] })).status, 200);
      const revoked = (await withOwner(path + '?clientId=105')).body;
      assert.equal(revoked.authorized, false);
      assert.equal(revoked.consentHistory.filter(item => item.action === 'revoked').length, 1);

      const registered = async (suffix, automatic) => {
        const name = { '0901': 'Eliana Machado Ramos', '0902': 'César Almeida Pinto', '0903': 'Norberto Leal Siqueira' }[suffix];
        const result = await withOwner('/api/data', { action: 'createClient', name, amount: '30', whatsapp: `(21) 95555-${suffix}`,
          dueDate: addDaysToDateKey(today, 1), registration: { requestId: randomUUID(), whatsappConsent: {
            automatic, evidence: 'Aceite no cadastro de validação local.',
          } } });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.body.id;
      };
      const renewed = await registered('0901', true);
      assert.equal((await withOwner(path + '?clientId=' + renewed)).body.automatic, true);
      assert.equal((await run()).status, 200);
      assert.equal(await statusFor(renewed, 'due0'), 'scheduled');
      await commit({ clientId: renewed, action: 'renew', expectedDueDate: addDaysToDateKey(today, 1) });
      for (let index = 0; index < 8 && await statusFor(renewed, 'renewal') !== 'accepted'; index++) {
        await delay(200);
        assert.equal((await run()).status, 200);
      }
      assert.equal(await statusFor(renewed, 'due0', addDaysToDateKey(today, 1)), 'canceled');
      assert.equal(await statusFor(renewed, 'renewal'), 'accepted');
      const confirmation = (await read()).find(item => item.payload.to.endsWith('0901'));
      const params = confirmation.payload.template.components[0].parameters.map(item => item.text);
      assert.equal(params[1], currency(3000));
      assert.equal(params[2], (await readClient(renewed)).dueDate.split('-').reverse().join('/'));

      const unknown = await registered('0902', false);
      assert.equal((await withOwner(path, { action: 'sendReminder', clientId: unknown })).status, 202);
      await waitFor(() => statusFor(unknown, 'manual'), 'uncertain');
      await conn.execute("UPDATE whatsapp_collection_messages SET state='sending',updated_at=? WHERE client_id=?", [before, unknown]);
      await run();
      assert.equal(await statusFor(unknown, 'manual'), 'uncertain');
      assert.equal((await read()).filter(item => item.payload.to.endsWith('0902')).length, 1);
      const delayed = (await read()).find(item => item.payload.to.endsWith('0902'));
      assert.equal((await signed({ statuses: [{ id: delayed.id, status: 'delivered', timestamp: seconds(),
        biz_opaque_callback_data: delayed.payload.biz_opaque_callback_data }] })).status, 200);
      assert.equal(await statusFor(unknown, 'manual'), 'delivered');

      const throttled = await registered('0903', false);
      assert.equal((await withOwner(path, { action: 'sendReminder', clientId: throttled })).status, 202);
      await waitFor(async () => (await read()).filter(item => item.payload.to.endsWith('0903')).length, 1);
      await waitFor(() => statusFor(throttled, 'manual'), 'scheduled');
      await run();
      assert.equal((await read()).filter(item => item.payload.to.endsWith('0903')).length, 1);
      await conn.execute("UPDATE whatsapp_collection_settings SET retry_after_at=NULL WHERE organization_id=11");
      await conn.execute("UPDATE whatsapp_collection_messages SET next_attempt_at='' WHERE client_id=?", [throttled]);
      assert.equal((await run()).status, 200);
      assert.equal(await statusFor(throttled, 'manual'), 'accepted');
      assert.equal((await read()).filter(item => item.payload.to.endsWith('0903')).length, 2);
    });

    await t.test('gerenciar assinatura separa cobrança, ciclo, operação e estorno', async () => {
      const upcoming = addDaysToDateKey(today, 1);
      const overdue = addDaysToDateKey(today, -1);
      const rangePath = '/api/finance?scope=year&period=' + today.slice(0, 4);
      const balance = async () => (await withOwner(rangePath)).body.summary.currentBalance;
      const collectionEligible = async (clientId) => {
        const result = await withOwner('/api/whatsapp/collections');
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return [...result.body.near, ...result.body.overdue].some(row => row.clientId === clientId);
      };
      const register = async (name, dueDate, cycle = 'monthly', payment = null, whatsapp = '') => {
        const result = await withOwner('/api/data', {
          action: 'createClient', name, dueDate, amount: '30', whatsapp,
          registration: { requestId: randomUUID(), subscription: { cycle }, payment },
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.body.id;
      };
      const initial = await register('QA Assinatura Anual', upcoming, 'annual', null, '21955508601');
      const oldStart = addDaysToDateKey(today, -15);
      const legacyDate = addMonthsToDateKey(oldStart, 1);
      const adjustment = { mode: 'first', startsOn: oldStart, paidOn: oldStart, amount: '30', method: 'cash' };
      const regular = await register('QA Mensalidade recorrente', legacyDate, 'monthly', adjustment);
      const courtesy = await register('QA Ciclo cortesia', today);
      const exempt = await register('QA Ciclo isento', today);
      const past = await register('QA Ciclo vencido', overdue);
      const reconciled = await register('QA Pix conciliado', today);
      const initialDetails = await readClient(initial);
      assert.deepEqual(initialDetails.openCharge, { type: 'initial', status: 'pending', dueDate: upcoming });
      assert.equal(initialDetails.blockStatus, 'active');
      assert.equal((await readClient(past)).openCharge.status, 'overdue');
      assert.equal((await readClient(regular)).openCharge.type, 'monthly');
      assert.equal(await collectionEligible(initial), true);
      const baseline = await balance();
      const prior = (await readClient(regular)).receipts.find(row => row.status === 'realized');

      const fields = (clientId, dueDate, chargeType, financialStatus, extra = {}) => ({
        clientId, expectedDueDate: dueDate, chargeType, financialStatus, action: 'financial',
        reason: 'Validação do ciclo financeiro', ...(financialStatus === 'paid' ? { paidOn: today, method: 'cash' } : {}), ...extra,
      });
      const undoFields = (clientId, eventId) => ({ clientId, eventId, action: 'reverse' });
      const reverseReason = 'Confirmação registrada por engano';
      const screenshots = [];
      const evidenceDir = process.env.AR_GESTOR_SUBSCRIPTION_EVIDENCE_DIR;
      if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
      const { AR_GESTOR_PUSH_BROWSER_MODULES: modules, AR_GESTOR_PUSH_CHROME: executablePath } = process.env;
      const remember = async (page, name) => {
        if (!evidenceDir) return;
        await page.screenshot({ path: join(evidenceDir, name) });
        screenshots.push(name);
      };
      const checkBrowser = Boolean(modules && executablePath);
      if (evidenceDir) assert.ok(checkBrowser, 'A geração de evidências exige Chromium e Playwright.');
      if (checkBrowser) {
        const { chromium } = createRequire(import.meta.url)(join(modules, 'playwright-core'));
        const { proxy, origin: browserOrigin } = await serveBrowserOverHttps(origin);
        let browser;
        try {
          browser = await chromium.launch({ executablePath, headless: true });
          for (const [width, scheme] of [[1440, 'light'], [375, 'dark'], [1440, 'dark'], [375, 'light']]) {
            const context = await browser.newContext({ viewport: { width, height: 920 }, colorScheme: scheme, ignoreHTTPSErrors: true });
            try {
              await context.addCookies([{ name: 'ar_session', value: owner.slice('ar_session='.length), url: browserOrigin, httpOnly: true, secure: true }]);
              const page = await context.newPage();
              const screen = async (clientId) => {
                await page.goto(browserOrigin + '/dashboard?cliente=' + clientId);
                const dialog = page.getByRole('dialog', { name: 'Gerenciar assinatura' });
                await dialog.getByLabel('Situação financeira').waitFor();
                assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
                assert.equal(await page.locator('html').evaluate(node => node.classList.contains('dark')), scheme === 'dark');
                return dialog;
              };
              const state = (dialog, label) => dialog.getByLabel(label, { exact: true }).evaluate(node => node.selectedOptions[0].textContent.trim());
              const change = async (financialStatus, reason = '') => {
                const dialog = page.getByRole('dialog', { name: 'Gerenciar assinatura' });
                await dialog.getByLabel('Situação financeira', { exact: true }).selectOption(financialStatus);
                const form = page.getByRole('dialog', { name: 'Registrar situação financeira' });
                if (financialStatus === 'paid') await form.getByLabel('Forma de pagamento').selectOption('cash');
                else await form.getByLabel('Motivo da concessão').fill(reason);
                await form.getByRole('button', { name: 'Ver prévia' }).click();
                await form.getByRole('button', { name: financialStatus === 'paid' ? 'Confirmar e registrar pagamento' : 'Confirmar alteração' }).click();
                await dialog.getByLabel('Situação financeira').waitFor();
                return dialog;
              };
              const undo = async () => {
                const dialog = page.getByRole('dialog', { name: 'Gerenciar assinatura' });
                await dialog.getByRole('button', { name: 'Reverter pagamento' }).click();
                const confirmation = page.getByRole('dialog', { name: 'Reverter pagamento' });
                await confirmation.getByLabel('Motivo do estorno').fill(reverseReason);
                await remember(page, `reversao-confirmacao-${width}-${scheme}.png`);
                await confirmation.getByRole('button', { name: 'Confirmar estorno' }).click();
                await dialog.getByLabel('Situação financeira').waitFor();
                return dialog;
              };
              const dialog = await screen(initial);
              assert.equal(await state(dialog, 'Tipo de cobrança'), 'Pagamento inicial');
              assert.equal(await state(dialog, 'Situação financeira'), 'Aguardando pagamento');
              assert.equal(await state(dialog, 'Situação da assinatura'), 'Ativa');
              await remember(page, `inicial-${width}-${scheme}.png`);
              if (width === 1440 && scheme === 'light') {
                assert.equal(await state(await change('paid'), 'Situação financeira'), 'Pago');
                const charged = await readClient(initial);
                assert.equal(charged.nextRegularCycle, 'annual');
                assert.equal(charged.openCharge.type, 'annual');
                assert.equal(await balance(), baseline + 360);
                assert.equal(await state(await undo(), 'Situação financeira'), 'Aguardando pagamento');
                assert.equal(await balance(), baseline);
                assert.equal(await collectionEligible(initial), true);
              }
              if (width === 375 && scheme === 'dark') {
                assert.equal(await state(await screen(regular), 'Tipo de cobrança'), 'Mensalidade');
                assert.equal(await state(await change('paid'), 'Situação financeira'), 'Pago');
                assert.equal(await state(await undo(), 'Situação financeira'), 'Aguardando pagamento');
                await screen(courtesy);
                assert.equal(await state(await change('courtesy', 'Cortesia integral do ciclo'), 'Situação financeira'), 'Cortesia');
                await remember(page, 'cortesia-mobile-escuro.png');
                await screen(exempt);
                assert.equal(await state(await change('exempt', 'Isenção integral do ciclo'), 'Situação financeira'), 'Isento');
                assert.equal(await state(await screen(past), 'Situação financeira'), 'Vencido');
              }
            } finally {
              await context.close();
            }
          }
        } finally {
          await browser?.close();
          proxy.closeAllConnections();
          await new Promise(resolve => proxy.close(resolve));
        }
      } else {
        const paidInitial = await commit(fields(initial, upcoming, 'initial', 'paid'));
        await commit(undoFields(initial, paidInitial.eventId), { eventId: paidInitial.eventId, reason: reverseReason });
        const paidRegular = await commit(fields(regular, legacyDate, 'monthly', 'paid', { paidOn: addDaysToDateKey(today, -2) }));
        await commit(undoFields(regular, paidRegular.eventId), { eventId: paidRegular.eventId, reason: reverseReason });
        await commit(fields(courtesy, today, 'initial', 'courtesy'));
        await commit(fields(exempt, today, 'initial', 'exempt'));
      }
      const restored = await readClient(initial);
      assert.equal(restored.dueDate, upcoming);
      assert.equal(restored.nextRegularCycle, 'annual');
      assert.equal(restored.receipts.filter(row => row.status === 'reversed').length, 1);
      assert.equal(restored.receipts.filter(row => row.status === 'reversal').length, 1);
      const audit = restored.events.find(event => event.action === 'reverse_payment');
      assert.equal(audit.reason, reverseReason);
      assert.equal(audit.actorName, 'Operador 11');
      assert.ok(Number.isFinite(Date.parse(audit.createdAt)));
      const older = await readClient(regular);
      assert.equal(older.dueDate, legacyDate);
      assert.equal(older.receipts.find(row => row.id === prior.id).status, 'realized');
      assert.equal(older.receipts.filter(row => row.status === 'reversal').length, 1);
      const finance = (await withOwner(rangePath)).body;
      assert.equal(finance.summary.currentBalance, baseline);
      for (const [clientId, kind] of [[courtesy, 'courtesy'], [exempt, 'exempt']]) {
        assert.equal((await readClient(clientId)).kind, kind);
        assert.equal((await readClient(clientId)).receipts.length, 0);
        assert.ok(!finance.accounts.receivable.some(row => row.clientId === clientId && row.dueDate === today));
      }
      const lateFields = fields(past, overdue, 'initial', 'paid');
      const latePlan = await preview(lateFields);
      const lateBody = confirmation(lateFields, latePlan);
      const replay = await Promise.all([withOwner(route, lateBody), withOwner(route, lateBody)]);
      assert.deepEqual(replay.map(row => row.status), [200, 200]);
      assert.equal(replay.filter(row => row.body.repeated === false).length, 1);
      const stale = await withOwner(route, { ...lateBody, requestId: randomUUID() });
      assert.ok([400, 409].includes(stale.status), JSON.stringify(stale.body));
      const eventId = replay.find(row => row.status === 200).body.eventId;
      const reverse = undoFields(past, eventId);
      const reversePlan = await preview(reverse);
      assert.equal(reversePlan.restoredFinancialStatus, 'overdue');
      const reversal = confirmation(reverse, reversePlan, { reason: reverseReason });
      assert.equal((await request(route, { body: reversal, cookie: other })).status, 404);
      assert.equal((await request(route, { body: reversal, cookie: member })).status, 403);
      const repeated = await Promise.all([withOwner(route, reversal), withOwner(route, reversal)]);
      assert.equal(repeated.filter(row => row.body.repeated === false).length, 1);
      assert.equal((await withOwner(route, { ...reversal, requestId: randomUUID() })).status, 409);
      assert.equal((await readClient(past)).openCharge.status, 'overdue');
      assert.equal((await readClient(past)).receipts.filter(row => row.status === 'reversal').length, 1);

      const oneOff = await commit(fields(initial, upcoming, 'one_off', 'paid', { chargeDueDate: today, amount: '14.50' }));
      assert.equal((await readClient(initial)).dueDate, upcoming);
      const oneOffUndo = undoFields(initial, oneOff.eventId);
      const oneOffPlan = await preview(oneOffUndo);
      assert.equal(oneOffPlan.restoredFinancialStatus, 'pending');
      assert.equal((await withOwner(route, confirmation(oneOffUndo, oneOffPlan, { reason: reverseReason }))).status, 200);
      assert.equal(await balance(), baseline);
      const pix = await commit(fields(reconciled, today, 'initial', 'paid', { method: 'pix' }));
      const pixReceipt = (await readClient(reconciled)).receipts.find(row => row.status === 'realized');
      await conn.execute('INSERT INTO finance_entry_details (transaction_id,organization_id,reconciled_on) VALUES (?,11,?)', [pixReceipt.id, today]);
      const blocked = await withOwner(route, { ...undoFields(reconciled, pix.eventId), stage: 'preview' });
      assert.equal(blocked.status, 409);
      assert.match(blocked.body.error, /Recebimento conciliado/);

      const oldInitial = (await readClient(regular)).events.find(event => event.action === 'initial_payment');
      const oldUndo = undoFields(regular, oldInitial.id);
      const oldPlan = await preview(oldUndo);
      assert.equal(oldPlan.restoredDueDate, oldStart);
      assert.equal((await withOwner(route, confirmation(oldUndo, oldPlan, { reason: reverseReason }))).status, 200);
      assert.equal((await readClient(regular)).openCharge.type, 'initial');
      for (const blockStatus of ['temporary_blocked', 'cancelled', 'active']) {
        await commit({ clientId: initial, action: 'operation', blockStatus, reason: 'Validação operacional' });
        const state = await readClient(initial);
        assert.equal(state.blockStatus, blockStatus);
        assert.equal(state.openCharge.status, 'pending');
        assert.equal(await collectionEligible(initial), blockStatus !== 'cancelled');
      }
      assert.equal((await request(`${route}?clientId=${initial}`, { cookie: other })).status, 404);
      if (evidenceDir) await writeFile(join(evidenceDir, 'validacao.json'), JSON.stringify({
        authenticatedBrowser: checkBrowser, syntheticCompanies: 2, authorizedAndUnauthorizedProfiles: 3,
        requirementsVerified: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        paymentAndReversalReplay: true, reconciledPixProtected: true, legacyInitialReversal: true,
        oneOffDoesNotRenew: true, cashRestored: true, collectionEligibleAfterReversal: true, screenshots: [...new Set(screenshots)],
      }, null, 2) + '\n');
    });

    await t.test('estorno de recebimento recompõe o débito, o vencimento, o bloqueio e o caixa', async () => {
      const dueDate = addDaysToDateKey(today, -10);
      const registered = await withOwner('/api/data', {
        action: 'createClient', name: 'Cliente Teste de Estorno', amount: '30', dueDate, registration: { requestId: randomUUID() },
      });
      assert.equal(registered.status, 200, JSON.stringify(registered.body));
      const clientId = registered.body.id;
      assert.equal((await withOwner('/api/data', { action: 'setClientBlock', id: clientId, blockStatus: 'permanently_blocked' })).status, 200);
      const [[{ created_at: blockedAuditAt }]] = await conn.execute(
        "SELECT created_at FROM audit_logs WHERE organization_id=11 AND entity_type='client' AND entity_id=? AND action='set_client_block' ORDER BY id DESC LIMIT 1",
        [String(clientId)],
      );
      const movedDate = addDaysToDateKey(dueDate, 1);
      const [cancel, move] = await Promise.all([dueDate, movedDate].map(day => conn.execute(
        "INSERT INTO financial_transactions (organization_id,client_id,created_by,type,category,description,amount,transaction_date,status,source,created_at) " +
          "VALUES (11,?,11,'income','Mensalidade de cliente','Cobrança de validação',30,?,'planned','manual',?)",
        [clientId, day, new Date().toISOString()],
      )));
      const financePath = '/api/finance?scope=year&period=' + today.slice(0, 4);
      const balanceBefore = (await withOwner(financePath)).body.summary.currentBalance;
      const renewal = { clientId, action: 'renew', expectedDueDate: dueDate };
      const decisions = { [cancel[0].insertId]: 'cancel', [move[0].insertId]: 'move' };
      const payment = await commit(renewal, { chargeDecisions: decisions });
      assert.equal((await readClient(clientId)).kind, 'paid');
      const [[saved]] = await conn.execute('SELECT before_state FROM subscription_events WHERE id=?', [payment.eventId]);
      const legacy = JSON.parse(saved.before_state);
      delete legacy.blockedAt;
      await conn.execute('UPDATE subscription_events SET before_state=? WHERE id=?', [JSON.stringify(legacy), payment.eventId]);

      const correction = { clientId, action: 'reverse' };
      const plan = await preview(correction);
      assert.equal(plan.restoredDueDate, dueDate);
      assert.equal(plan.restoredStatus, 'Bloqueio definitivo');
      assert.equal(plan.affectedCharges, 2);
      const { AR_GESTOR_PUSH_BROWSER_MODULES: modules, AR_GESTOR_PUSH_CHROME: executablePath } = process.env;
      if (modules && executablePath) {
        const require = createRequire(import.meta.url);
        const { chromium } = require(join(modules, 'playwright-core'));
        const { proxy, origin: browserOrigin } = await serveBrowserOverHttps(origin);
        let browser;
        try {
          browser = await chromium.launch({ executablePath, headless: true });
          for (const [width, colorScheme] of [[1440, 'light'], [375, 'dark']]) {
            const context = await browser.newContext({ viewport: { width, height: 845 }, colorScheme, ignoreHTTPSErrors: true });
            try {
              await context.addCookies([{ name: 'ar_session', value: owner.slice('ar_session='.length), url: browserOrigin, httpOnly: true, secure: true }]);
              const page = await context.newPage();
              await page.goto(browserOrigin + '/dashboard?cliente=' + clientId);
              const management = page.getByRole('dialog', { name: 'Gerenciar assinatura' });
              const previewResponse = page.waitForResponse(response => response.url().endsWith(route) && response.request().method() === 'POST');
              await management.getByRole('button', { name: 'Reverter pagamento' }).click();
              const response = await previewResponse;
              assert.equal(response.status(), 200, await response.text());
              const dialog = page.getByRole('dialog', { name: 'Reverter pagamento' });
              await dialog.getByText('Bloqueio definitivo', { exact: true }).waitFor({ timeout: 4000 });
              await dialog.getByLabel('Motivo do estorno').fill('Recebimento lançado por engano.');
              assert.ok(await dialog.getByRole('button', { name: 'Confirmar estorno' }).isEnabled());
              assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
            } finally { await context.close(); }
          }
        } finally {
          await browser?.close();
          proxy.closeAllConnections();
          await new Promise(resolve => proxy.close(resolve));
        }
      }

      const body = confirmation(correction, plan, { eventId: plan.eventId, reason: 'Recebimento lançado por engano.' });
      assert.equal((await request(route, { body, cookie: other })).status, 404);
      assert.equal((await request(route, { body, cookie: member })).status, 403);
      const repeated = await Promise.all([withOwner(route, body), withOwner(route, body)]);
      assert.deepEqual(repeated.map(result => result.status), [200, 200], JSON.stringify(repeated));
      assert.equal(repeated.filter(result => result.body.repeated === false).length, 1);

      const restored = await readClient(clientId);
      assert.equal(restored.dueDate, dueDate);
      assert.equal(restored.blockStatus, 'permanently_blocked');
      assert.equal(restored.blockedAt, blockedAuditAt);
      assert.equal(restored.lastPayment, null);
      assert.equal(restored.paidUntil, null);
      assert.equal(restored.lastPaidAt, null);
      assert.equal(restored.receipts.filter(row => row.status === 'reversed').length, 1);
      assert.equal(restored.receipts.filter(row => row.status === 'reversal').length, 1);
      assert.deepEqual(restored.receipts.filter(row => row.status === 'planned').map(row => row.transactionDate).sort(), [dueDate, movedDate]);
      assert.ok(restored.events.some(row => row.action === 'reverse_payment' && row.reason === body.reason));
      const financeAfter = (await withOwner(financePath)).body;
      assert.equal(financeAfter.summary.currentBalance, balanceBefore);
      assert.ok(financeAfter.accounts.receivable.some(row => row.clientId === clientId && row.dueDate === dueDate && row.overdue));
      assert.equal((await withOwner(route, { ...body, requestId: randomUUID() })).status, 409);
      await commit(renewal, { chargeDecisions: decisions });
      assert.equal((await readClient(clientId)).receipts.find(row => row.id === cancel[0].insertId).status, 'cancelled');
    });

    await t.test('digitalização exige comprovante de pagamento e vincula Pix já conciliado sem duplicar o caixa', async () => {
      const documentsPath = '/api/finance/documents';
      const pdf = (label) => new File([`%PDF-1.7\n${label}\nstartxref\n0\n%%EOF\n`], label + '.pdf', { type: 'application/pdf' });
      const documentHash = async file => createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex');
      async function save(file, review, cookie = owner) {
        const form = new FormData();
        form.set('document', file);
        form.set('review', JSON.stringify({ confirmed: true, requestId: randomUUID(), sha256: await documentHash(file), ...review }));
        const response = await fetch(origin + documentsPath, { method: 'PUT', headers: { cookie }, body: form, signal: AbortSignal.timeout(20_000) });
        return { status: response.status, body: await response.json() };
      }
      const cash = async () => {
        const [[row]] = await conn.query("SELECT COUNT(*) AS total FROM financial_transactions WHERE organization_id=11 AND status='realized'");
        return Number(row.total);
      };
      const originalCash = await cash();
      const title = pdf('boleto-teste');
      const fields = { kind: 'boleto', direction: 'expense', description: 'Boleto fictício da digitalização',
        total: '42,15', issueDate: today, movementDate: today, dueDate: today };
      const inspection = await withOwner(documentsPath, { fields, sha256: await documentHash(title) });
      assert.equal(inspection.status, 200, JSON.stringify(inspection.body));
      assert.equal(await cash(), originalCash);
      const unsafe = await save(title, { mode: 'postMovement', category: 'Serviços', fields, cashConfirmed: true });
      assert.equal(unsafe.status, 400, JSON.stringify(unsafe.body));
      assert.match(unsafe.body.error, /Use um comprovante/);
      const fiscalKey = '35261212345678000190550010000000421000000001';
      const xml = new File([`<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${fiscalKey}"><ide><nNF>42</nNF><mod>55</mod></ide><emit><CNPJ>12345678000190</CNPJ><xNome>Fornecedor fictício</xNome></emit><total><ICMSTot><vNF>42.15</vNF></ICMSTot></total></infNFe></NFe>`],
        'nota-ficticia.xml', { type: 'application/xml' });
      const mislabeledXml = await save(xml, { mode: 'postMovement', category: 'Serviços', fields: { ...fields, kind: 'proof' }, cashConfirmed: true });
      assert.equal(mislabeledXml.status, 400, JSON.stringify(mislabeledXml.body));
      assert.match(mislabeledXml.body.error, /Use um comprovante/);
      const scheduled = await save(title, { mode: 'schedule', category: 'Serviços', fields });
      assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body));
      const [[scheduledEntry]] = await conn.execute('SELECT id, status, settled_date FROM financial_transactions WHERE organization_id=11 AND description=?', [fields.description]);
      assert.equal(scheduledEntry.status, 'planned');
      assert.equal(scheduledEntry.settled_date, null);
      const unprovenSettlement = await save(title, { mode: 'settle', targetId: scheduledEntry.id, fields, cashConfirmed: true });
      assert.equal(unprovenSettlement.status, 400, JSON.stringify(unprovenSettlement.body));
      assert.equal(await cash(), originalCash);
      const paymentProof = pdf('comprovante-boleto-teste');
      const settlement = { mode: 'settle', targetId: scheduledEntry.id, fields: { ...fields, kind: 'proof' } };
      assert.equal((await save(paymentProof, settlement)).status, 400);
      const cleared = await save(paymentProof, { ...settlement, cashConfirmed: true });
      assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
      assert.equal(await cash(), originalCash + 1);

      const endToEnd = 'E12345678' + 'N'.repeat(23);
      const [deposit] = await conn.execute("INSERT INTO financial_transactions (organization_id,created_by,type,category,description,amount,transaction_date,settled_date,status,source,created_at) VALUES (11,11,'income','Serviços','Recebimento fictício conciliado',37.90,?,?,'realized','manual',?)",
        [today, today, new Date().toISOString()]);
      await conn.execute('INSERT INTO finance_entry_details (transaction_id,organization_id,reconciled_on,reconciliation_reference) VALUES (?,11,?,?)',
        [deposit.insertId, today, 'Efí Pix ' + endToEnd.toLowerCase().replace(/^e/, 'E')]);
      const pixProof = pdf('comprovante-pix-teste');
      const pixFields = { kind: 'pix', direction: 'income', method: 'PIX', pixId: endToEnd, total: '37,90',
        issueDate: today, movementDate: today, description: 'Mesmo Pix fictício' };
      const identify = { fields: pixFields, sha256: await documentHash(pixProof) };
      const match = await withOwner(documentsPath, identify);
      assert.equal(match.status, 200, JSON.stringify(match.body));
      assert.deepEqual([match.body.matches[0]?.id, match.body.matches[0]?.recordedPix], [deposit.insertId, true]);
      const outside = await request(documentsPath, { cookie: other, body: identify });
      assert.equal(outside.status, 200, JSON.stringify(outside.body));
      assert.equal(outside.body.matches.some(item => item.recordedPix), false);
      assert.equal((await request(documentsPath, { cookie: member, body: identify })).status, 403);
      const doubleDeposit = await save(pixProof, { mode: 'postMovement', category: 'Serviços', fields: pixFields,
        cashConfirmed: true, duplicateReason: 'Tentativa de criar registro duplicado', confirmedDuplicates: [deposit.insertId] });
      assert.equal(doubleDeposit.status, 409, JSON.stringify(doubleDeposit.body));
      assert.match(doubleDeposit.body.error, /Pix já foi registrado/);
      const wrongTarget = await save(pixProof, { mode: 'link', fields: pixFields, targetId: scheduledEntry.id });
      assert.equal(wrongTarget.status, 409, JSON.stringify(wrongTarget.body));
      const link = { mode: 'link', fields: pixFields, targetId: deposit.insertId, requestId: randomUUID() };
      const repeated = await Promise.all([save(pixProof, link), save(pixProof, link)]);
      assert.deepEqual(repeated.map(result => result.status), [200, 200], JSON.stringify(repeated));
      assert.equal(repeated.filter(result => result.body.replayed).length, 1);
      const [[file]] = await conn.execute('SELECT COUNT(*) AS total FROM finance_receipts WHERE organization_id=11 AND transaction_id=?', [deposit.insertId]);
      assert.equal(Number(file.total), 1);
      assert.equal(await cash(), originalCash + 2);
    });

    await t.test('central fiscal arquiva, revisa, vincula e agenda parcelas com isolamento', async () => {
      const api = '/api/finance/documents';
      const filename = 'danfe-qa-arquivo.pdf';
      const makePdf = label => new File([`%PDF-1.7\n${label}\nstartxref\n0\n%%EOF\n`], filename, { type: 'application/pdf' });
      const original = makePdf('arquivo original da central fiscal');
      const proof = makePdf('comprovante de transferência independente da despesa QA');
      const cashier = (await withOwner('/api/finance/enterprise')).body.accounts[0];
      const balance = async () => (await withOwner('/api/finance?scope=year&period=' + today.slice(0, 4))).body.summary.currentBalance;
      const ledgerCount = async () => (await conn.execute('SELECT COUNT(*) AS total FROM financial_transactions WHERE organization_id=11'))[0][0].total;
      const baseline = await balance();
      const count = await ledgerCount();
      const getSnapshot = async () => (await withOwner('/api/finance/enterprise')).body;
      const beforeSnapshot = await getSnapshot();
      const fiscal = { identity: { series: '7' }, issuer: { name: 'Comércio QA Central Fiscal' },
        recipient: { name: 'Empresa 11' }, totals: { products: '100,00' },
        items: [{ code: 'AR-L012', description: 'Material de expediente', quantity: '2', total: '100,00' }] };
      const fields = { kind: 'invoice', direction: 'expense', party: fiscal.issuer.name, number: 'QA0012',
        total: '100,00', issueDate: today, dueDate: today, movementDate: today, description: 'Documento QA Central Fiscal' };
      const save = async (input, file = original, cookie = owner, attachment) => {
        const sha256 = createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex');
        const form = new FormData();
        form.append('document', file);
        if (attachment) form.append('proof', attachment);
        form.append('review', JSON.stringify({ requestId: randomUUID(), confirmed: true, sha256, catalog: true, fiscal, fields,
          category: 'Materiais de teste', ...input }));
        const response = await fetch(origin + api, { method: 'PUT', body: form, headers: { cookie } });
        return { status: response.status, body: await response.json() };
      };
      const listed = async query => (await withOwner(api + '?' + query)).body.rows;
      const good = result => assert.equal(result.status, 200, JSON.stringify(result.body));
      good(await save({ mode: 'pending' }));
      assert.equal(await balance(), baseline);
      assert.equal(await ledgerCount(), count);
      const [pending] = await listed('status=pending&product=AR-L012');
      assert.equal(pending.status, 'pending');
      assert.equal((await request(api + '?fiscal=' + pending.id, { cookie: other })).status, 404);
      assert.equal((await request(api + '?fiscal=' + pending.id + '&original=1', { cookie: other })).status, 404);
      assert.equal((await request(api + '?fiscal=' + pending.id, { cookie: member })).status, 403);
      const originalReceived = await fetch(origin + api + '?fiscal=' + pending.id + '&original=1', { headers: { cookie: owner } });
      assert.deepEqual(Buffer.from(await originalReceived.arrayBuffer()), Buffer.from(await original.arrayBuffer()));
      good(await save({ mode: 'archive', fiscalId: pending.id, revision: 1 }));
      assert.equal(await balance(), baseline);
      assert.equal(await ledgerCount(), count);
      assert.equal((await save({ mode: 'archive', fiscalId: pending.id, revision: 1 })).status, 409);
      assert.equal((await save({ mode: 'archive' })).status, 409);
      const archive = (await withOwner(api + '?fiscal=' + pending.id)).body;
      assert.equal(archive.status, 'archived');
      assert.equal(archive.history[0].revision, 2);
      assert.equal(archive.history[0].actor, 'Operador 11');
      const previous = (await withOwner(api + '?fiscal=' + pending.id + '&revision=1')).body;
      assert.equal(previous.fiscal.items[0].code, 'AR-L012');
      const parts = [{ number: '01', dueDate: addDaysToDateKey(today, 5), total: '40,00' },
        { number: '02', dueDate: addDaysToDateKey(today, 27), total: '60,00' }];
      good(await save({ mode: 'schedule', fiscalId: pending.id, revision: 2, installments: parts, useInstallments: true }));
      assert.equal(await balance(), baseline);
      const linked = (await withOwner(api + '?fiscal=' + pending.id)).body;
      assert.equal(linked.status, 'linked');
      assert.deepEqual(linked.transactions.map(item => [item.amount, item.date]).sort((left, right) => left[0] - right[0]),
        [[40, parts[0].dueDate], [60, parts[1].dueDate]]);
      const signedLedger = (await withOwner('/api/finance/enterprise')).body;
      assert.ok(linked.transactions.every(item => signedLedger.receipts.some(receipt => receipt.transactionId === item.id)));
      good(await save({ mode: 'edit', fiscalId: pending.id, revision: 3 }));
      assert.equal(await ledgerCount(), count + 2);
      const outgoing = makePdf('NF de saída QA');
      const clientId = 101;
      good(await save({ mode: 'schedule', fields: { ...fields, direction: 'income', number: 'QA0013', dueDate: addDaysToDateKey(today, 7),
        description: 'Recebível QA Central Fiscal' }, clientId }, outgoing));
      const paid = makePdf('NF QA compra já paga');
      const paidFields = { ...fields, number: 'QA0014', total: '11,25', description: 'Pagamento QA Central Fiscal' };
      assert.equal((await save({ mode: 'postMovement', fields: paidFields, cashConfirmed: true }, paid)).status, 400);
      good(await save({ mode: 'postMovement', fields: paidFields, cashConfirmed: true, proofType: 'transfer', proofConfirmed: true,
        accountId: cashier?.id }, paid, owner, proof));
      assert.equal(await balance(), baseline - 11.25);
      const snapshot = await getSnapshot();
      const model = preparedFinance(snapshot);
      const beforeModel = preparedFinance(beforeSnapshot);
      const bounds = financePeriod('month', today.slice(0, 7), today);
      const beforeBi = businessIntelligence(beforeSnapshot, beforeModel, bounds.start, bounds.next, '', '').periods[0];
      const bi = businessIntelligence(snapshot, model, bounds.start, bounds.next, '', '').periods[0];
      const beforeExecutive = executiveFinance(beforeModel, bounds, today);
      const executive = executiveFinance(model, bounds, today);
      assert.equal(bi.expense - (beforeBi.expense ?? 0), 1125);
      assert.equal(bi.result - (beforeBi.result ?? 0), -1125);
      assert.equal(bi.balance - (beforeBi.balance ?? 0), -1125);
      assert.equal(executive.balance - beforeExecutive.balance, -1125);
      const account = cashier?.id ?? 0;
      assert.equal((accountsBalances(model.cash, today).get(account) ?? 0) - (accountsBalances(beforeModel.cash, today).get(account) ?? 0), -1125);
      const dre = financialResult(executive.selected);
      assert.equal(dre.expense - beforeExecutive.result.expense, 1125);
      assert.ok(linked.transactions.every(item => executive.payables.some(title => title.entry?.id === item.id)));
      assert.ok(executive.receivables.some(title => title.description === 'Recebível QA Central Fiscal' && title.openCents === 10000));
      const forecast = view => cashProjection(view.cash, view.titles, bounds.start, addMonthsToDateKey(bounds.next, 1), today)
        .reduce((sums, month) => [sums[0] + month.expectedReceipts, sums[1] + month.expectedPayments], [0, 0]);
      const [receiptsBefore, paymentsBefore] = forecast(beforeModel);
      const [receiptsAfter, paymentsAfter] = forecast(model);
      assert.deepEqual([receiptsAfter - receiptsBefore, paymentsAfter - paymentsBefore], [10000, 10000]);
      const [expense] = await listed('q=QA0014&financial=realized');
      const expenseDetails = (await withOwner(api + '?fiscal=' + expense.id)).body;
      const payment = expenseDetails.transactions[0].id;
      good(await withOwner('/api/finance/enterprise', { action: 'reconcile', id: payment, requestId: randomUUID(),
        transactionDate: today, reference: 'Extrato fiscal QA' }));
      assert.equal((await getSnapshot()).entries.find(entry => entry.id === payment).details.reconciliationReference, 'Extrato fiscal QA');
      assert.equal(await balance(), baseline - 11.25);
      const attachment = makePdf('documento fiscal adicional da despesa QA');
      good(await save({ mode: 'linkPayment', targetId: payment, fields: { ...fields, number: 'QA0015', total: '11,25' } }, attachment));
      assert.equal(await balance(), baseline - 11.25);
      const csv = await fetch(origin + api + '?export=items&product=AR-L012', { headers: { cookie: owner } });
      assert.equal(csv.status, 200);
      assert.match(await csv.text(), /Material de expediente/);
      assert.equal((await request(api + '?q=QA0014', { cookie: other })).body.rows.length, 0);
    });

    const { AR_GESTOR_DOCUMENT_BROWSER_MODULES: documentBrowserModules, AR_GESTOR_DOCUMENT_CHROME: documentChrome } = process.env;
    if (documentBrowserModules && documentChrome) {
      await t.test('navegador reconhece boleto digital, PDF digitalizado, foto de DANFE e NF-e parcelada', async () => {
        const require = createRequire(import.meta.url);
        const { chromium } = require(join(documentBrowserModules, 'playwright-core'));
        const { proxy, origin: browserOrigin } = await serveBrowserOverHttps(origin);
        let browser;
        try {
          browser = await chromium.launch({ executablePath: documentChrome, headless: true });
          await checkFinanceDocumentBrowser(browser, browserOrigin, owner);
        } finally {
          await browser?.close();
          proxy.closeAllConnections();
          await new Promise(resolve => proxy.close(resolve));
        }
      });
    }
  } catch (error) {
    if (log) t.diagnostic(log);
    throw error;
  } finally {
    if (server && server.exitCode === null) {
      const exited = once(server, 'exit').catch(() => null);
      server.kill();
      await Promise.race([exited, delay(4000)]);
    }
    try {
      await conn?.end();
      if (created) await admin.query(`DROP DATABASE \`${database}\``);
    } finally {
      await admin.end();
      await unlink(captureFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
      await rmdir(captureDir);
    }
  }
});
