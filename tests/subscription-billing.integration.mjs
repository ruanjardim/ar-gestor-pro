import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { addDaysToDateKey, addMonthsToDateKey, saoPauloDateKey } from '../lib/business-date.ts';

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
    await conn.execute('INSERT INTO clients (id,organization_id,name,phone,observation,due_date,amount,block_status) VALUES (?,?,?,?,?,?,?,?)',
      [id, id === 201 ? 12 : 11, `Cadastro de teste ${id}`, id === 105 ? '21955550105' : '', '', today, 30, id === 101 ? 'permanently_blocked' : 'active']);
  }
  for (const [id, clientId, amount, status, transactionDate] of [
    [1001, 101, 30, 'planned', today], [1002, 104, 75, 'realized', today], [1003, 106, 30, 'planned', today],
    [1004, 104, 30, 'planned', addDaysToDateKey(addMonthsToDateKey(today, 1), 1)],
    [1005, 108, 150, 'realized', addDaysToDateKey(today, -1)],
  ]) {
    await conn.execute(`INSERT INTO financial_transactions
      (id,organization_id,client_id,created_by,type,category,description,amount,transaction_date,status,settled_date,source,created_at)
      VALUES (?,11,?,11,'income','Mensalidade de cliente',?,?,?,?,?,?,?)`,
    [id, clientId, `Movimentação de teste ${id}`, amount, transactionDate, status, status === 'realized' ? transactionDate : null,
      id === 1005 ? 'client_initial_payment' : 'manual', now]);
  }
  await conn.execute('UPDATE clients SET last_paid_at = ? WHERE id = 108', [`${addDaysToDateKey(today, -1)}T23:00:00.000Z`]);
}

async function configureMock(conn) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(credentialsKey).digest(), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ phoneNumberId: '999999', accessToken: 'token-ficticio' })), cipher.final(), cipher.getAuthTag(),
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
  timeout: 155_000,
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
      META_APP_SECRET: webhookSecret, AUTOMATION_SECRET: 'segredo-sintetico-automacao' };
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
    const health = await withOwner('/api/health');
    assert.equal(health.status, 200, JSON.stringify(health.body));
    assert.equal(health.body.checks.subscriptions, true);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const migration = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
      assert.equal(migration.status, 0, migration.stdout + migration.stderr);
    }
    assert.equal((await conn.query("SELECT COUNT(*) AS count FROM app_schema_migrations WHERE name='0009_flexible_subscription_billing'"))[0][0].count, 1);
    assert.equal((await request(`${route}?clientId=101`)).status, 401);
    assert.equal((await request(`${route}?clientId=101`, { cookie: other })).status, 404);
    assert.equal((await request(`${route}?clientId=101`, { cookie: member })).status, 403);
    t.diagnostic('Base anterior preservada, migração idempotente, leitura e permissões verificadas.');

    const first = { clientId: 101, action: 'advance', amount: '180.00', paidOn: today, method: 'pix', months: '6',
      startMode: 'date', startsOn: today, reason: 'Pagamento de seis meses' };
    const sixMonths = addMonthsToDateKey(today, 6);
    const automatic = { ...first, dateMode: 'automatic', accessUntil: addDaysToDateKey(sixMonths, -1), nextDueDate: sixMonths };
    const firstPlan = await preview(automatic);
    assert.equal(firstPlan.proposal.nextDueDate, sixMonths);
    assert.deepEqual(firstPlan.pending.map(row => row.id), [1001]);
    const wrongDates = await withOwner(route, { ...automatic, stage: 'preview', nextDueDate: addDaysToDateKey(sixMonths, 1) });
    assert.equal(wrongDates.status, 400);
    assert.match(wrongDates.body.error, /próximo vencimento esperado/);
    assert.equal((await withOwner(route, confirmation(automatic, firstPlan))).status, 409);
    const firstCommit = confirmation(automatic, firstPlan, { chargeDecisions: { 1001: 'cancel' } });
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
    assert.equal(afterFirst.paidUntil, addDaysToDateKey(sixMonths, -1));
    assert.equal(afterFirst.receipts.find(row => row.id === 1001).status, 'cancelled');
    assert.equal((await conn.query('SELECT status FROM financial_transactions WHERE id=1001'))[0][0].status, 'planned');
    assert.equal((await withOwner('/api/finance', { action: 'settleTransaction', id: 1001 })).status, 409);
    assert.equal((await withOwner('/api/data', { action: 'setClientBlock', id: 101, blockStatus: 'temporary_blocked' })).status, 409);
    const year = today.slice(0, 4);
    const financeNow = await withOwner(`/api/finance?scope=year&period=${year}`);
    assert.equal(financeNow.status, 200, JSON.stringify(financeNow.body));
    assert.ok(financeNow.body.accounts.receivable.every(row => row.clientId !== 101 || row.dueDate >= sixMonths));
    assert.equal(financeNow.body.summary.ledger.income, 405);
    const projected = await withOwner(`/api/finance?scope=year&period=${sixMonths.slice(0, 4)}`);
    assert.deepEqual(projected.body.accounts.receivable.filter(row => row.clientId === 101).map(row => [row.dueDate, row.amount]), [[sixMonths, 30]]);
    const repeatedAdvance = { ...first, startMode: 'append' };
    const duplicatePreview = await preview(repeatedAdvance);
    assert.equal(duplicatePreview.alreadyRecordedReceipts.length, 1);
    const duplicateAttempt = await withOwner(route, confirmation(repeatedAdvance, duplicatePreview, { confirmNewReceipt: true }));
    assert.equal(duplicateAttempt.status, 409);
    assert.match(duplicateAttempt.body.error, /pagamento vinculado/);
    const appended = { ...first, amount: '175', startMode: 'append', reason: 'Nova cobertura consecutiva' };
    const appendPlan = await preview(appended);
    assert.equal(appendPlan.proposal.coverage.startsOn, sixMonths);
    await commit(appended);
    const twelveMonths = addMonthsToDateKey(sixMonths, 6);
    assert.equal((await readClient(101)).dueDate, twelveMonths);
    assert.equal((await readClient(101)).accessUntil, addDaysToDateKey(twelveMonths, -1));
    t.diagnostic('Oito confirmações simultâneas produziram um recebimento. A projeção considera apenas o vencimento efetivo.');

    await commit({ clientId: 102, action: 'credit', creditKind: 'bonus', unit: 'days', quantity: '10', reason: 'Bônus comercial' });
    const credit = await readClient(102);
    assert.equal(credit.creditDays, 10);
    assert.equal(credit.receipts.length, 0);
    assert.equal(credit.events[0].actorName, 'Operador 11');
    await commit({ clientId: 103, action: 'cycle', cycle: 'semiannual', planName: 'Plano familiar', reason: 'Ciclo acertado' });
    await commit({ clientId: 103, action: 'renew', expectedDueDate: today });
    assert.equal((await readClient(103)).dueDate, sixMonths);
    assert.equal((await readClient(103)).receipts[0].amount, 180);
    await commit({ clientId: 107, action: 'cycle', cycle: 'annual', reason: 'Ciclo acertado' });
    await commit({ clientId: 107, action: 'renew', expectedDueDate: today });
    assert.equal((await readClient(107)).dueDate, addMonthsToDateKey(today, 12));
    assert.equal((await readClient(107)).receipts[0].amount, 360);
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

    await configureMock(conn);
    const runs = await Promise.all(Array.from({ length: 3 }, () => withOwner('/api/whatsapp', { action: 'runAutomationNow' })));
    assert.ok(runs.every(result => result.status === 200), JSON.stringify(runs));
    assert.equal(runs.reduce((sent, result) => sent + result.body.sent, 0), 1);
    const delivered = (await readFile(captureFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].payload.to, '5521955550105');
    assert.equal((await withOwner('/api/whatsapp', { action: 'sendClient', clientId: 105, kind: 'due' })).status, 409);
    const callback = { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [{ id: delivered[0].id, status: 'delivered' }] } }] }] };
    const signature = 'sha256=' + createHmac('sha256', webhookSecret).update(JSON.stringify(callback)).digest('hex');
    assert.equal((await request('/api/whatsapp/webhook', { body: callback, headers: { 'x-hub-signature-256': signature } })).status, 200);
    const [messageLogs] = await conn.query('SELECT client_id, status FROM message_logs');
    assert.deepEqual(messageLogs.map(row => [row.client_id, row.status]), [[105, 'delivered']]);
    t.diagnostic('Três execuções da automação realizaram um envio simulado, com retorno assinado do webhook.');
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
