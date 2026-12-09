import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createECDH, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { addDaysToDateKey, saoPauloDateKey } from '../lib/business-date.ts';

const dbUrl = process.env.AR_GESTOR_PUSH_TEST_DB_URL;
const repo = fileURLToPath(new URL('../', import.meta.url));
const fixture = new URL('./fixtures/billing-web-push.mjs', import.meta.url);
const notificationRoute = '/api/billing-notifications';
const jobRoute = '/api/automation/billing-push';

function subscription(name) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  return { endpoint: `https://fcm.googleapis.com/fcm/send/ar-gestor-qa-${name}`,
    keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

async function checkDashboard(origin, cookie) {
  const modules = process.env.AR_GESTOR_PUSH_BROWSER_MODULES;
  const executablePath = process.env.AR_GESTOR_PUSH_CHROME;
  if (!modules || !executablePath) return;
  const require = createRequire(import.meta.url);
  const { chromium } = require(join(modules, 'playwright'));
  const context = await chromium.launchPersistentContext('', { executablePath, headless: true,
    viewport: { width: 390, height: 844 }, isMobile: true });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    const pending = '/dashboard?cobrancas=pendentes';
    await page.goto(origin + pending);
    await page.waitForURL(url => url.pathname === '/login' && url.searchParams.get('next') === pending);
    await context.addCookies([{ name: 'ar_session', value: cookie.slice('ar_session='.length), url: origin, httpOnly: true }]);
    await page.goto(origin + pending);
    await page.getByRole('heading', { name: 'Cobranças pendentes' }).waitFor();
    const row = page.getByRole('row').filter({ hasText: 'Cliente QA 101' });
    await row.waitFor();
    assert.match(await row.innerText(), /2 dias em atraso/);
    assert.equal(await page.getByText('Cliente QA 104', { exact: true }).count(), 0);
    await row.getByRole('button', { name: 'WhatsApp', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Preparar cobrança pelo WhatsApp' });
    await editor.getByRole('textbox', { name: 'Mensagem' }).fill('Mensagem de QA & edição');
    const url = new URL(await editor.getByRole('link', { name: 'Abrir WhatsApp' }).getAttribute('href'));
    assert.equal(url.hostname, 'wa.me');
    assert.equal(url.searchParams.get('text'), 'Mensagem de QA & edição');
    assert.equal(await editor.getByRole('button', { name: 'Confirmar envio manual' }).isDisabled(), true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Notificações/ }).click();
    const central = page.getByRole('dialog', { name: 'Central Inteligente de Cobranças' });
    await central.getByText('Histórico', { exact: true }).waitFor();
    const box = await central.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 391 && box.y >= 0 && box.y + box.height <= 845, JSON.stringify(box));
    await page.getByRole('button', { name: 'Cobranças pendentes', exact: true }).click();
    await page.getByRole('heading', { name: 'Cobranças pendentes' }).waitFor();
  } finally { await context.close(); }
}

void test('central com MySQL descartável, Web Push, proteção por empresa e WhatsApp manual', {
  skip: !dbUrl && 'Configure um servidor MySQL local descartável pelo AR_GESTOR_PUSH_TEST_DB_URL.', timeout: 120_000,
}, async () => {
  const url = new URL(dbUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port && ['', '/'].includes(url.pathname) && !url.search);
  const database = `ar_push_qa_${randomBytes(6).toString('hex')}`;
  const admin = await mysql.createConnection(url.href);
  const received = [];
  const mockPush = createServer((request, response) => {
    let size = 0;
    request.on('data', chunk => { size += chunk.length; });
    request.on('end', () => {
      received.push({ path: request.url, size, vapid: request.headers.authorization?.startsWith('vapid ') });
      response.writeHead(request.url.endsWith('-expired') ? 410 : 201).end();
    });
  });
  mockPush.listen(0, '127.0.0.1');
  await once(mockPush, 'listening');
  const port = Number(process.env.AR_GESTOR_PUSH_TEST_PORT ?? '33638');
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const origin = `http://127.0.0.1:${port}`;
  const secret = randomBytes(32).toString('hex');
  let conn;
  let app;
  let created = false;
  let logs = '';
  const signal = () => AbortSignal.timeout(12_000);
  const request = async (path, { body, cookie, cron } = {}) => {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET', signal: signal(),
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}),
        ...(cron ? { 'x-ar-automation-secret': secret } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, cookie: response.headers.get('set-cookie'), body: await response.json() };
  };
  try {
    await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    created = true;
    url.pathname = database;
    conn = await mysql.createConnection(url.href);
    const base = new URL('../drizzle/', import.meta.url);
    for (const file of (await readdir(base)).filter(name => /^000[0-6]_.+\.sql$/.test(name)).sort()) {
      for (const statement of (await readFile(new URL(file, base), 'utf8')).split('--> statement-breakpoint')) {
        if (statement.trim()) await conn.query(statement);
      }
    }
    const env = { ...process.env, DATABASE_URL: url.href, CREDENTIALS_KEY: randomBytes(32).toString('hex'), WEB_PUSH_VAPID_PRIVATE_KEY: '',
      AUTOMATION_SECRET: secret, AR_GESTOR_PUSH_CAPTURE_PORT: String(mockPush.address().port), NEXT_TELEMETRY_DISABLED: '1' };
    const migrate = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    assert.equal(migrate.status, 0, migrate.stderr);
    const today = saoPauloDateKey();
    const stamp = new Date().toISOString();
    const password = randomBytes(20).toString('hex');
    const salt = randomBytes(16);
    const hash = `pbkdf2$100000$${salt.toString('base64')}$${pbkdf2Sync(password, salt, 100_000, 32, 'sha256').toString('base64')}`;
    for (const id of [11, 12, 13]) {
      await conn.execute('INSERT INTO organizations (id,name,slug,created_at) VALUES (?,?,?,?)', [id, `QA ${id}`, `push-${id}`, stamp]);
      await conn.execute("INSERT INTO users (id,organization_id,name,email,password_hash,role,created_at) VALUES (?,?,?,?,?,'master',?)",
        [id, id, `QA ${id}`, `push-${id}@example.test`, hash, stamp]);
    }
    for (const [id, org, offset, amount] of [[101, 11, -2, 49.90], [102, 11, 0, 25], [103, 11, 1, 30], [104, 11, -1, 90], [105, 11, 30, 90], [201, 12, -8, 210]]) {
      await conn.execute('INSERT INTO clients (id,organization_id,name,phone,observation,due_date,amount) VALUES (?,?,?,?,?,?,?)',
        [id, org, `Cliente QA ${id}`, '21900000000', '', addDaysToDateKey(today, offset), amount]);
    }
    await conn.execute(`INSERT INTO subscription_events
      (organization_id,client_id,action,reason,starts_on,ends_before,coverage_kind,request_id,request_hash,before_state,after_state,created_at)
      VALUES (11,104,'advance','Cobertura de teste',?,?,'paid',?,'qa','{}','{}',?)`,
    [addDaysToDateKey(today, -3), addDaysToDateKey(today, 3), randomUUID(), stamp]);

    app = spawn(process.execPath, ['--import', fixture.href, 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
      { cwd: repo, env, windowsHide: true });
    for (const stream of [app.stdout, app.stderr]) stream.on('data', chunk => { logs = (logs + chunk.toString()).slice(-4000); });
    let healthy = false;
    for (let count = 0; count < 55 && app.exitCode === null; count += 1) {
      try {
        const health = await request('/api/health');
        if (health.body.checks?.billingPush) { healthy = true; break; }
      } catch { /* o servidor ainda está iniciando */ }
      await delay(250);
    }
    assert.ok(healthy, logs);
    const login = async id => {
      const response = await request('/api/auth', { body: { action: 'login', email: `push-${id}@example.test`, password } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.cookie.split(';')[0];
    };
    const [owner, other, empty] = await Promise.all([login(11), login(12), login(13)]);
    const action = (cookie, body) => request(notificationRoute, { cookie, body });
    const read = cookie => request(notificationRoute, { cookie });
    assert.equal((await read()).status, 401);
    assert.equal((await request(jobRoute, { body: {} })).status, 401);
    assert.deepEqual((await read(owner)).body.preferences, { enabled: false, sendAt: '08:00', late: true, today: true, tomorrow: true });
    const device = subscription('active');
    const expired = subscription('expired');
    assert.equal((await action(owner, { action: 'subscribe', subscription: device })).status, 200);
    assert.equal((await action(owner, { action: 'subscribe', subscription: expired })).status, 200);
    assert.equal((await action(empty, { action: 'subscribe', subscription: subscription('without-bills') })).status, 200);
    assert.equal((await action(empty, { action: 'preferences', preferences: { enabled: true, sendAt: '00:00', late: true, today: true, tomorrow: true } })).status, 200);
    assert.equal((await action(other, { action: 'subscribe', subscription: device })).status, 409);
    assert.equal((await action(other, { action: 'test', endpoint: device.endpoint })).status, 409);
    assert.equal((await action(owner, { action: 'test', endpoint: device.endpoint })).status, 200);
    assert.equal((await action(owner, { action: 'test', endpoint: device.endpoint })).status, 429);
    const save = await action(owner, { action: 'preferences', preferences: { enabled: true, sendAt: '00:00', late: true, today: true, tomorrow: true } });
    assert.equal(save.status, 200);
    const runs = await Promise.all([1, 2].map(() => request(jobRoute, { body: {}, cron: true })));
    assert.ok(runs.every(result => result.status === 200), JSON.stringify(runs.map(result => result.body)) + logs);
    assert.equal(runs.reduce((sum, run) => sum + (run.body.created ?? 0), 0), 1);
    assert.equal(runs.reduce((sum, run) => sum + (run.body.sent ?? 0), 0), 1);
    assert.equal((await request(jobRoute, { body: {}, cron: true })).body.created, 0);
    assert.equal(received.length, 3);
    assert.ok(received.every(push => push.vapid && push.size > 15));
    assert.equal((await action(owner, { action: 'device', endpoint: expired.endpoint })).body.registered, false);

    const inbox = (await read(owner)).body;
    assert.equal(inbox.unread, 1);
    assert.equal(inbox.notifications.length, 1);
    const [notification] = inbox.notifications;
    assert.deepEqual([notification.late, notification.today, notification.tomorrow, notification.overdueCents], [1, 1, 1, 4990]);
    assert.equal(JSON.stringify(notification).includes('Cliente QA'), false);
    assert.equal((await read(other)).body.unread, 0);
    assert.equal((await read(empty)).body.notifications.length, 0);
    await checkDashboard(origin, owner);
    await action(other, { action: 'read', id: notification.id });
    assert.equal((await read(owner)).body.unread, 1);
    await action(owner, { action: 'readAll' });
    assert.equal((await read(owner)).body.unread, 0);

    const prepared = await request('/api/whatsapp?action=prepareClient&clientId=101', { cookie: owner });
    assert.equal(prepared.status, 200);
    assert.match(prepared.body.message, /Cliente QA 101/);
    const [emptyLogs] = await conn.query('SELECT id FROM message_logs');
    assert.equal(emptyLogs.length, 0);
    const confirm = { action: 'confirmAssisted', clientId: 101, phone: prepared.body.phone, message: prepared.body.message, confirmationId: randomUUID() };
    assert.equal((await request('/api/whatsapp', { cookie: other, body: confirm })).status, 404);
    assert.equal((await request('/api/whatsapp', { cookie: owner, body: confirm })).status, 200);
    assert.equal((await request('/api/whatsapp', { cookie: owner, body: confirm })).status, 200);
    const [history] = await conn.query('SELECT status FROM message_logs');
    assert.deepEqual(history.map(row => row.status), ['manual_confirmed']);
    assert.equal((await action(owner, { action: 'unsubscribe', endpoint: device.endpoint })).status, 200);
    assert.equal((await action(owner, { action: 'device', endpoint: device.endpoint })).body.registered, false);
  } finally {
    if (app?.exitCode === null) { app.kill(); await once(app, 'exit').catch(() => undefined); }
    mockPush.closeAllConnections();
    await new Promise(resolve => mockPush.close(resolve));
    await conn?.end();
    if (created) await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});
