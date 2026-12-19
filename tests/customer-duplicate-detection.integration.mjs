import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const root = fileURLToPath(new URL('../', import.meta.url));
const localDatabaseUrl = process.env.AR_GESTOR_DUPLICATE_TEST_DB_URL;
const port = Number(process.env.AR_GESTOR_DUPLICATE_TEST_PORT ?? 33568);
const origin = `http://127.0.0.1:${port}`;
const fixturePassword = 'somente-para-teste-local';
const primaryDraft = {
  name: 'Sara Cardoso Lima',
  phone: '(21) 99872-3456',
  whatsapp: '(21) 98765-4321',
  dueDate: '2026-12-31',
  amount: 30,
};

async function seedLegacyDatabase(conn) {
  const migrations = new URL('../drizzle/', import.meta.url);
  const legacy = (await readdir(migrations)).filter((file) => /^000[0-6]_.+\.sql$/.test(file)).sort();
  for (const migration of legacy) {
    const sql = await readFile(new URL(migration, migrations), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim()) await conn.query(statement);
    }
  }

  const now = new Date().toISOString();
  const salt = randomBytes(16);
  const derived = pbkdf2Sync(fixturePassword, salt, 100_000, 32, 'sha256');
  const passwordHash = `pbkdf2$100000$${salt.toString('base64')}$${derived.toString('base64')}`;
  for (const id of [11, 12]) {
    await conn.execute('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', [id, `Empresa ${id}`, `qa-${id}`, now]);
    await conn.execute('INSERT INTO users (id, organization_id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, id, 'Operador de teste', `qa-${id}@example.test`, passwordHash, 'master', now]);
  }
  await conn.query("INSERT INTO categories (id, organization_id, name) VALUES (110, 11, 'Assinaturas')");
  const legacyClients = [
    [101, 11, 'João Carlos da Silva', '(21) 99871-2345', 110],
    [102, 11, 'João C. da Silva', '+55 21 99871-2345', null],
    [201, 12, 'João Carlos da Silva', '(21) 99871-2345', null],
  ];
  for (const row of legacyClients) {
    await conn.execute("INSERT INTO clients (id, organization_id, name, phone, category_id, observation, due_date, amount) VALUES (?, ?, ?, ?, ?, '', '2026-12-31', 30)", row);
  }
  await conn.execute("INSERT INTO client_phones (organization_id, client_id, label, phone, created_at) SELECT organization_id, id, 'Principal', phone, ? FROM clients", [now]);
  await conn.execute("INSERT INTO client_devices (organization_id, client_id, tv, app, created_at) VALUES (11, 101, 'TV de teste', 'Player de teste', ?)", [now]);
  await conn.execute("INSERT INTO financial_transactions (organization_id, client_id, created_by, type, category, description, amount, transaction_date, settled_date, source, created_at) VALUES (11, 101, 11, 'income', 'Mensalidade', 'Mensalidade de teste', 30, '2026-12-01', '2026-12-01', 'manual', ?)", [now]);
}

async function legacySnapshot(conn) {
  const statements = [
    'SELECT id, organization_id, name, phone, category_id, due_date, amount FROM clients ORDER BY id',
    'SELECT * FROM client_phones ORDER BY id',
    'SELECT * FROM client_devices ORDER BY id',
    'SELECT * FROM financial_transactions ORDER BY id',
    'SELECT * FROM categories ORDER BY id',
  ];
  const snapshots = [];
  for (const statement of statements) {
    const [rows] = await conn.query(statement);
    snapshots.push(rows);
  }
  return snapshots;
}

async function request(path, { body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body) headers['content-type'] = 'application/json';
  const response = await fetch(origin + path, {
    headers,
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function logIn(id) {
  const result = await request('/api/auth', { body: { email: `qa-${id}@example.test`, password: fixturePassword } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const cookie = result.headers.get('set-cookie');
  assert.ok(cookie?.startsWith('ar_session='));
  return cookie.split(';', 1)[0];
}

void test('migração, relatório, concorrência e auditoria nas rotas com MariaDB local', {
  skip: !localDatabaseUrl && 'Defina AR_GESTOR_DUPLICATE_TEST_DB_URL para uma instância local de teste.',
  timeout: 130_000,
}, async (t) => {
  const url = new URL(localDatabaseUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.hostname, '127.0.0.1', 'Use uma instância descartável em 127.0.0.1.');
  assert.ok(url.port && ['', '/'].includes(url.pathname), 'Informe a porta e deixe o nome do banco em branco.');
  assert.equal(url.search, '');
  assert.ok(Number.isSafeInteger(port) && port >= 1024 && port <= 65535);
  const dbName = `ar_gestor_duplicate_qa_${randomBytes(8).toString('hex')}`;
  const admin = await mysql.createConnection(url.href);
  let conn;
  let app;
  let createdDatabase = false;
  let log = '';

  try {
    await admin.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    createdDatabase = true;
    url.pathname = dbName;
    conn = await mysql.createConnection(url.href);
    await seedLegacyDatabase(conn);
    const before = await legacySnapshot(conn);
    const env = { ...process.env, DATABASE_URL: url.href, NEXT_TELEMETRY_DISABLED: '1' };

    // Start the same way a managed Next.js host can, without the npm start hook.
    app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: root, env, windowsHide: true,
    });
    const onLog = (chunk) => { log = (log + chunk.toString()).slice(-4000); };
    app.stdout.on('data', onLog);
    app.stderr.on('data', onLog);
    app.on('error', (error) => { log += error.message; });
    let ready = false;
    for (let attempt = 0; attempt < 80 && app.exitCode === null; attempt += 1) {
      try {
        const health = await fetch(origin + '/login', { signal: AbortSignal.timeout(500) });
        if (health.ok) { await health.body?.cancel(); ready = true; break; }
      } catch { /* O processo ainda está iniciando. */ }
      await delay(250);
    }
    assert.ok(ready, log);

    const [orgA, orgB] = await Promise.all([logIn(11), logIn(12)]);
    const [legacyListA, legacyListB] = await Promise.all([
      request('/api/data', { cookie: orgA }),
      request('/api/data', { cookie: orgB }),
    ]);
    assert.equal(legacyListA.status, 200, JSON.stringify(legacyListA.body));
    assert.equal(legacyListB.status, 200, JSON.stringify(legacyListB.body));
    assert.deepEqual(legacyListA.body.clients.map((client) => client.id).sort(), [101, 102]);
    assert.deepEqual(legacyListB.body.clients.map((client) => client.id), [201]);
    const codesFrom = response => Object.fromEntries(response.body.clients.map(client => [client.id, client.registryCode]));
    assert.deepEqual(codesFrom(legacyListA), { 101: 1, 102: 2 });
    assert.deepEqual(codesFrom(legacyListB), { 201: 1 });
    assert.ok(legacyListA.body.clients.every((client) => client.whatsapp === ''));
    t.diagnostic('Next.js iniciado sem npm start e listagem autenticada preservada no banco sem a coluna WhatsApp.');

    const duplicatePath = '/api/clients/duplicates';
    assert.equal((await request(duplicatePath)).status, 401);
    const reportA = await request(duplicatePath, { cookie: orgA });
    const reportB = await request(duplicatePath, { cookie: orgB });
    assert.equal(reportA.status, 200, JSON.stringify(reportA.body));
    assert.deepEqual(reportA.body.conflicts.map(({ current, conflict }) => [current.id, conflict.id, conflict.risk]), [[101, 102, 'high']]);
    assert.equal(reportB.status, 200);
    assert.equal(reportB.body.count, 0);
    assert.deepEqual(await legacySnapshot(conn), before);
    t.diagnostic('Relatório encontrou um par na empresa A e nenhum na empresa B, sem alterar os dados.');

    const [preMigrationColumns] = await conn.query("SHOW COLUMNS FROM clients LIKE 'whatsapp'");
    assert.equal(preMigrationColumns.length, 0, 'A leitura de clientes legados não deve exigir a coluna WhatsApp.');
    const readyWithMigration = await request('/api/health');
    assert.equal(readyWithMigration.status, 200, JSON.stringify(readyWithMigration.body));
    assert.equal(readyWithMigration.body.checks.customerDuplicates, true);
    const [migrated] = await conn.query('SELECT whatsapp FROM clients ORDER BY id');
    assert.ok(migrated.every((row) => row.whatsapp === ''));
    for (const _ of [1, 2]) {
      const migration = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(migration.status, 0, migration.stdout + migration.stderr);
    }
    const [migrationRows] = await conn.query("SELECT name FROM app_schema_migrations WHERE name = '0008_customer_duplicate_detection'");
    assert.equal(migrationRows.length, 1);
    assert.deepEqual(await legacySnapshot(conn), before);
    t.diagnostic('Migração executada durante a verificação do servidor e confirmada idempotente no script de inicialização.');

    const create = (cookie, draft = primaryDraft) => request('/api/data', { cookie, body: { action: 'createClient', ...draft } });
    const [parallel, otherTenant] = await Promise.all([
      Promise.all(Array.from({ length: 8 }, () => create(orgA))),
      create(orgB),
    ]);
    assert.equal(otherTenant.status, 200, JSON.stringify(otherTenant.body));
    const successful = parallel.filter((result) => result.status === 200);
    const blocked = parallel.filter((result) => result.status === 409 && result.body.code === 'CUSTOMER_DUPLICATE');
    assert.equal(successful.length, 1, JSON.stringify(parallel.map(({ status, body }) => [status, body.error])));
    assert.equal(blocked.length, 7, JSON.stringify(parallel.map(({ status, body }) => [status, body.error])));
    const newId = successful[0].body.id;
    const detection = blocked[0].body.duplicate;
    assert.equal(detection.risk, 'high');
    assert.deepEqual(detection.matches.map((match) => match.id), [newId]);
    t.diagnostic('Oito cadastros simultâneos na mesma empresa resultaram em uma gravação e sete alertas.');

    const [initialPayments] = await conn.execute("SELECT organization_id, client_id FROM financial_transactions WHERE source = 'client_initial_payment' ORDER BY organization_id");
    assert.deepEqual(initialPayments, [
      { organization_id: 11, client_id: newId },
      { organization_id: 12, client_id: otherTenant.body.id },
    ]);
    const override = {
      ...primaryDraft,
      amount: 0,
      duplicateResolution: {
        confirmedDistinct: true,
        justification: 'Contato compartilhado confirmado pela equipe.',
        conflictIds: [newId],
        fingerprint: detection.fingerprint,
      },
    };
    assert.equal((await create(orgA, { ...override, duplicateResolution: { ...override.duplicateResolution, justification: '' } })).status, 409);
    const accepted = await create(orgA, override);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const [audits] = await conn.execute("SELECT user_id, risk, conflict_client_ids, reasons, justification FROM client_duplicate_decisions WHERE organization_id = 11 AND decision = 'confirmed_distinct' AND client_id = ?", [accepted.body.id]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].user_id, 11);
    assert.equal(audits[0].risk, 'high');
    assert.deepEqual(JSON.parse(audits[0].conflict_client_ids), [newId]);
    assert.match(audits[0].reasons, /Telefone coincidente/);
    assert.equal(audits[0].justification, override.duplicateResolution.justification);
    t.diagnostic('A confirmação com justificativa gravou a exceção com vínculo ao cliente e ao operador.');

    const edited = await request('/api/data', {
      cookie: orgB,
      body: { action: 'updateClient', id: otherTenant.body.id, name: primaryDraft.name, phone: primaryDraft.phone, dueDate: primaryDraft.dueDate, amount: 30 },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const [updatedClients] = await conn.execute('SELECT whatsapp FROM clients WHERE id = ?', [otherTenant.body.id]);
    assert.equal(updatedClients[0].whatsapp, primaryDraft.whatsapp);
    const incomplete = await create(orgB, { name: 'Zuleica Fontenele', amount: 0 });
    assert.equal(incomplete.status, 200, JSON.stringify(incomplete.body));

    await t.test('códigos são estáveis por empresa e o contador não recua após edição ou exclusão', async () => {
      const listCodes = async cookie => {
        const result = await request('/api/data', { cookie });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return codesFrom(result);
      };
      assert.deepEqual(await listCodes(orgA), { 101: 1, 102: 2, [newId]: 3, [accepted.body.id]: 4 });
      assert.deepEqual(await listCodes(orgB), { 201: 1, [otherTenant.body.id]: 2, [incomplete.body.id]: 3 });

      const concurrent = await Promise.all(['Estúdio Carmim', 'Oficina Pedra Verde', 'Instituto Nuvem Clara']
        .map(name => create(orgA, { name, amount: 0 })));
      assert.ok(concurrent.every(result => result.status === 200), JSON.stringify(concurrent.map(result => result.body)));
      const assignedA = await listCodes(orgA);
      assert.deepEqual(concurrent.map(result => assignedA[result.body.id]).sort((a, b) => a - b), [5, 6, 7]);

      assert.equal((await request('/api/data', { cookie: orgB, body: { action: 'deleteClient', id: incomplete.body.id } })).status, 200);
      const replacement = await create(orgB, { name: 'Laboratório Pinhais', amount: 0 });
      assert.equal(replacement.status, 200, JSON.stringify(replacement.body));
      assert.deepEqual(await listCodes(orgB), { 201: 1, [otherTenant.body.id]: 2, [replacement.body.id]: 4 });
      assert.deepEqual(await listCodes(orgA), assignedA);
    });
  } finally {
    if (app && app.exitCode === null && app.signalCode === null && app.pid) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
    try {
      await conn?.end();
      if (createdDatabase) await admin.query(`DROP DATABASE \`${dbName}\``);
    } finally {
      await admin.end();
    }
  }
});
