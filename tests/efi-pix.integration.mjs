import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createECDH, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, writeFile, chmod, rm } from 'node:fs/promises';
import { createServer as createHttp, request as requestHttp } from 'node:http';
import { createServer as createHttps, request as requestHttps } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { addDaysToDateKey, addMonthsToDateKey, saoPauloDateKey } from '../lib/business-date.ts';
import { serveBrowserOverHttps } from './fixtures/browser-https.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const bankFixture = new URL('./fixtures/efi-pix-transport.mjs', import.meta.url).href;
const pushFixture = new URL('./fixtures/billing-web-push.mjs', import.meta.url).href;
const dbUrl = process.env.AR_GESTOR_PIX_TEST_DB_URL;
const today = saoPauloDateKey();
const issueRoute = '/api/finance/pix';
const jobRoute = '/api/automation/billing-push';
const certificatePass = 'senha-sintetica-mtls';
const clientAuth = 'Basic ' + Buffer.from('qa-client:qa-secret').toString('base64');
const merchantKey = randomUUID();
const brCode = '0002010102125204000053039865802BR5910HOMOLOGACAO6009SAO PAULO6304TEST';
const qrImage = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path fill="white" d="M0 0h9v9H0z"/><path d="M1 1h2v2H1zM6 1h2v2H6zM1 6h2v2H1zM4 5h3v1H4z"/></svg>',
).toString('base64');

async function credentials(directory) {
  const openssl = process.env.AR_GESTOR_PIX_TEST_OPENSSL || 'openssl';
  const run = (...args) => {
    const executed = spawnSync(openssl, args, { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    assert.equal(executed.status, 0, executed.error?.message || executed.stderr);
  };
  await writeFile(join(directory, 'server.ext'), 'subjectAltName=DNS:pix-h.api.efipay.com.br,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  await writeFile(join(directory, 'client.ext'), 'extendedKeyUsage=clientAuth\n');
  run('req', '-x509', '-days', '2', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=AR Pix QA CA', '-keyout', 'ca.key', '-out', 'ca.crt');
  for (const type of ['server', 'client']) {
    run('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=AR Pix QA ' + type, '-keyout', type + '.key', '-out', type + '.csr');
    run('x509', '-req', '-days', '2', '-in', type + '.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial',
      '-extfile', type + '.ext', '-out', type + '.crt');
  }
  run('pkcs12', '-export', '-in', 'client.crt', '-inkey', 'client.key', '-out', 'client.p12', '-passout', 'pass:' + certificatePass);
  await chmod(join(directory, 'client.p12'), 0o600);
  return {
    p12: join(directory, 'client.p12'), root: join(directory, 'ca.crt'),
    ca: await readFile(join(directory, 'ca.crt')), cert: await readFile(join(directory, 'server.crt')), key: await readFile(join(directory, 'server.key')),
  };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

function testBank(tls) {
  const charges = new Map();
  const pix = new Map();
  const paths = [];
  const server = createHttps({ ...tls, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' }, async (request, response) => {
    const url = new URL(request.url, 'https://pix-h.api.efipay.com.br');
    const path = url.pathname;
    paths.push([request.method, path, request.socket.authorized]);
    const json = (code, body) => response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const data = [];
    for await (const chunk of request) data.push(chunk);
    const body = data.length ? JSON.parse(Buffer.concat(data).toString('utf8')) : null;
    if (path === '/oauth/token') {
      if (request.headers.authorization !== clientAuth || body?.grant_type !== 'client_credentials') return json(401, {});
      return json(200, { access_token: 'oauth-sintetico', expires_in: 3600, scope: 'cob.write cob.read pix.read webhook.write webhook.read payloadlocation.read' });
    }
    if (request.headers.authorization !== 'Bearer oauth-sintetico') return json(401, {});
    if (path === '/v2/pix') return json(200, { pix: [...pix.values()].filter(item => !url.searchParams.get('txid') || item.txid === url.searchParams.get('txid')) });
    if (path.startsWith('/v2/pix/')) {
      const payment = pix.get(path.split('/').at(-1));
      return payment ? json(200, payment) : json(400, { nome: 'pix_nao_encontrado' });
    }
    if (/^\/v2\/loc\/\d+\/qrcode$/.test(path)) return json(200, { qrcode: brCode, imagemQrcode: qrImage });
    if (path.startsWith('/v2/cob/')) {
      const txid = path.split('/').at(-1);
      const current = charges.get(txid);
      if (request.method === 'PUT') {
        if (current || body?.chave !== merchantKey) return json(409, {});
        const charge = { txid, status: 'ATIVA', chave: merchantKey, valor: body.valor, pix: [],
          calendario: { criacao: new Date().toISOString(), expiracao: body.calendario.expiracao }, loc: { id: charges.size + 1 } };
        charges.set(txid, charge);
        return json(201, charge);
      }
      if (!current) return json(400, { nome: 'cobranca_nao_encontrada' });
      if (request.method === 'PATCH' && current.status === 'ATIVA' && body?.status === 'REMOVIDA_PELO_USUARIO_RECEBEDOR') current.status = body.status;
      return json(200, current);
    }
    return json(404, {});
  });
  function receive(txid, value, fee) {
    const payment = { txid, endToEndId: 'E12345678' + randomBytes(12).toString('hex').slice(0, 23), chave: merchantKey,
      valor: value, horario: new Date().toISOString(), ...(fee === undefined ? {} : { gnExtras: { tarifa: fee } }) };
    pix.set(payment.endToEndId, payment);
    const charge = charges.get(txid);
    charge.status = 'CONCLUIDA';
    charge.pix.push(payment);
    return payment;
  }
  return { server, charges, paths, receive };
}

async function checkPixUi(origin, owner) {
  const modules = process.env.AR_GESTOR_PUSH_BROWSER_MODULES;
  const chrome = process.env.AR_GESTOR_PUSH_CHROME;
  if (!modules || !chrome) return false;
  const require = createRequire(import.meta.url);
  const { chromium, webkit, devices } = require(join(modules, 'playwright-core'));
  const proxy = await serveBrowserOverHttps(origin);
  try {
    const engines = [{ browser: chromium, executablePath: chrome, widths: [1440, 320, 375, 390, 430] }];
    if (process.env.AR_GESTOR_PUSH_WEBKIT === '1') engines.push({ browser: webkit, metrics: devices['iPhone 12'], widths: [320, 375, 390, 430] });
    for (const engine of engines) {
      const browser = await engine.browser.launch({ executablePath: engine.executablePath, headless: true });
      try {
        const context = await browser.newContext({ ...engine.metrics, ignoreHTTPSErrors: true, colorScheme: 'light' });
        await context.addCookies([{ name: 'ar_session', value: owner.slice('ar_session='.length), url: proxy.origin, httpOnly: true, secure: true }]);
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(proxy.origin + '/dashboard');
        await page.getByRole('button', { name: 'Financeiro', exact: true }).click();
        await page.getByRole('button', { name: 'Central de Cobranças', exact: true }).click();
        await page.getByRole('tab', { name: 'Pix Efí' }).click();
        await page.getByRole('heading', { name: 'Cobranças Pix' }).waitFor();
        const panel = page.locator('.efi-panel');
        for (const dark of [false, true]) {
          if (dark) {
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
          }
          for (const width of engine.widths) {
            await page.setViewportSize({ width, height: 844 });
            const row = panel.getByRole('row').filter({ hasText: 'Cliente Pix 101' });
            await row.getByRole('button', { name: 'Ver cobrança' }).click();
            const dialog = page.getByRole('dialog', { name: /Cobrança Pix · Cliente Pix 101/ });
            const qr = dialog.getByRole('img', { name: 'QR Code Pix emitido pela Efí' });
            await qr.waitFor();
            assert.match(await qr.getAttribute('src'), /^data:image\/svg\+xml;base64,/);
            const fitting = await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().width <= innerWidth);
            assert.equal(fitting, true, 'A janela de cobrança excede a largura disponível em ' + width);
            const [payer] = await Promise.all([context.waitForEvent('page'), dialog.getByRole('link', { name: 'Abrir link' }).click()]);
            await payer.getByRole('heading', { name: 'Pagamento Pix' }).waitFor();
            assert.ok(await payer.getByRole('img').isVisible());
            assert.equal(await payer.getByText('Cliente Pix 101').count(), 0);
            await payer.close();
            await dialog.getByRole('button', { name: 'Close' }).click();
            await dialog.waitFor({ state: 'hidden' });
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Rolagem horizontal em ' + width);
          }
        }
      } finally { await browser.close(); }
    }
  } finally {
    proxy.proxy.closeAllConnections();
    await new Promise(resolve => proxy.proxy.close(resolve));
  }
  return true;
}

void test('Pix Efí com mTLS, QR, baixa, webhook verificado, cron, tarifas e isolamento', {
  skip: !dbUrl && 'Configure uma instância MariaDB local descartável pelo AR_GESTOR_PIX_TEST_DB_URL.',
  timeout: 240_000,
}, async t => {
  const url = new URL(dbUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port && ['', '/'].includes(url.pathname) && !url.search);
  const name = 'ar_pix_qa_' + randomBytes(7).toString('hex');
  const directory = await mkdtemp(join(tmpdir(), 'ar-pix-qa-'));
  const admin = await mysql.createConnection(url.href);
  const password = randomBytes(16).toString('hex');
  const cron = randomBytes(32).toString('hex');
  const hook = randomBytes(32).toString('hex');
  const salt = randomBytes(16).toString('base64');
  const hash = 'pbkdf2$100000$' + salt + '$' + pbkdf2Sync(password, Buffer.from(salt, 'base64'), 100_000, 32, 'sha256').toString('base64');
  const port = Number(process.env.AR_GESTOR_PIX_TEST_PORT || 33639);
  const origin = 'http://127.0.0.1:' + port;
  let app, relay, portal, bank, push, conn;
  let logs = '';
  let created = false;
  const captured = [];
  async function api(path, cookie, body, headers = {}) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(18_000),
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : text, headers: response.headers };
  }
  try {
    const tls = await credentials(directory);
    bank = testBank(tls);
    const bankPort = await listen(bank.server);
    const unauthenticated = await new Promise(resolve => {
      const req = requestHttps({ hostname: '127.0.0.1', port: bankPort, ca: tls.ca }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve('TLS recusado')); req.end();
    });
    assert.equal(unauthenticated, 'TLS recusado');
    push = createHttp((request, response) => {
      captured.push(request.url);
      request.resume();
      response.writeHead(201).end();
    });
    const pushPort = await listen(push);
    await admin.query('CREATE DATABASE ' + name + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    created = true;
    url.pathname = name;
    conn = await mysql.createConnection(url.href);
    const base = new URL('../drizzle/', import.meta.url);
    for (const file of (await readdir(base)).filter(name => /^000[0-6]_.+\.sql$/.test(name)).sort()) {
      for (const sql of (await readFile(new URL(file, base), 'utf8')).split('--> statement-breakpoint')) if (sql.trim()) await conn.query(sql);
    }
    const env = {
      ...process.env, DATABASE_URL: url.href, CREDENTIALS_KEY: randomBytes(32).toString('hex'), WEB_PUSH_VAPID_PRIVATE_KEY: '',
      AUTOMATION_SECRET: cron, NEXT_TELEMETRY_DISABLED: '1', EFI_PIX_ENABLED: 'true', EFI_PIX_ENV: 'sandbox', EFI_PIX_ALLOW_PRODUCTION: 'false',
      EFI_PIX_ORGANIZATION_ID: '11', EFI_PIX_ACCOUNT_ID: '11', EFI_PIX_KEY: merchantKey, EFI_PIX_SANDBOX_DATABASE: name,
      EFI_PIX_CLIENT_ID: 'qa-client', EFI_PIX_CLIENT_SECRET: 'qa-secret', EFI_PIX_P12_PATH: tls.p12, EFI_PIX_P12_PASSPHRASE: certificatePass,
      EFI_PIX_LINK_SECRET: randomBytes(32).toString('hex'), EFI_PIX_WEBHOOK_SECRET: hook, EFI_PIX_WEBHOOK_PUBLIC_URL: '',
      AR_GESTOR_PIX_QA_BANK_PORT: String(bankPort), AR_GESTOR_PIX_QA_BANK_CA: tls.root, AR_GESTOR_PUSH_CAPTURE_PORT: String(pushPort),
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const migrations = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
      assert.equal(migrations.status, 0, migrations.stderr);
    }
    const stamp = new Date().toISOString();
    for (const id of [11, 12]) await conn.execute('INSERT INTO organizations (id,name,slug,created_at) VALUES (?,?,?,?)',
      [id, 'Empresa QA', 'efi-pix-' + id, stamp]);
    for (const [id, company, role, access] of [[11, 11, 'master', true], [12, 12, 'master', true], [13, 11, 'member', false]]) {
      await conn.execute('INSERT INTO users (id,organization_id,name,email,password_hash,role,finance_access,created_at) VALUES (?,?,?,?,?,?,?,?)',
        [id, company, 'Operador QA', 'pix-' + id + '@example.test', hash, role, access, stamp]);
    }
    await conn.execute("INSERT INTO finance_accounts (id,organization_id,name,kind) VALUES (11,11,'Efí QA','bank')");
    const dues = new Map([[101, addDaysToDateKey(today, -2)], [102, today], [103, today], [104, today], [105, today], [106, today], [201, today]]);
    for (const [id, due] of dues) {
      await conn.execute("INSERT INTO clients (id,organization_id,name,phone,observation,due_date,amount) VALUES (?,?,?,'','',?,?)",
        [id, id === 201 ? 12 : 11, 'Cliente Pix ' + id, due, 7]);
    }
    await conn.execute("INSERT INTO whatsapp_collection_messages (organization_id,client_id,event_key,kind,due_date,scheduled_for,created_at,updated_at) VALUES (11,101,'qa-pix-due','due0',?,?,?,?)",
      [dues.get(101), today + 'T09:00', stamp, stamp]);
    app = spawn(process.execPath, ['--import', bankFixture, '--import', pushFixture, 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
      { cwd: repo, env, windowsHide: true });
    for (const stream of [app.stdout, app.stderr]) stream.on('data', bytes => { logs = (logs + bytes.toString()).slice(-5000); });
    let ready = false;
    for (let n = 0; n < 60 && app.exitCode === null; n++) {
      try { if ((await api('/api/health')).status === 200) { ready = true; break; } } catch { /* aguarda servidor */ }
      await delay(250);
    }
    assert.ok(ready, logs);
    const login = async id => {
      const res = await api('/api/auth', null, { email: 'pix-' + id + '@example.test', password });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.headers.get('set-cookie').split(';')[0];
    };
    const [owner, other, member] = await Promise.all([login(11), login(12), login(13)]);
    const pix = (body, cookie = owner) => api(issueRoute, cookie, body);
    const detail = async id => (await api(issueRoute + '?charge=' + id, owner)).body;
    assert.equal((await api(issueRoute)).status, 401);
    assert.equal((await api(issueRoute, member)).status, 403);
    assert.deepEqual((await api(issueRoute, other)).body, { enabled: false });
    assert.equal((await pix({ action: 'create', clientId: 201, dueDate: today })).status, 409);
    const diagnostic = await pix({ action: 'diagnose' });
    assert.equal(diagnostic.status, 200, JSON.stringify(diagnostic.body));
    assert.deepEqual(diagnostic.body.missing, []);
    assert.equal(diagnostic.body.fixedDue, false);
    assert.equal(diagnostic.body.reports, false);
    assert.ok(bank.paths.every(path => path[2]));
    const key = createECDH('prime256v1'); key.generateKeys();
    const device = { endpoint: 'https://web.push.apple.com/ar-gestor-qa-pix-owner',
      keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
    assert.equal((await api('/api/billing-notifications', owner, { action: 'subscribe', subscription: device })).status, 200);
    const issue = async clientId => {
      const res = await pix({ action: 'create', clientId, dueDate: dues.get(clientId) });
      assert.equal(res.status, 200, JSON.stringify(res.body) + logs);
      return res.body;
    };
    const first = await issue(101);
    assert.equal(first.status, 'overdue');
    assert.equal((await issue(101)).txid, first.txid);
    assert.equal(bank.paths.filter(row => row[0] === 'PUT' && row[1].includes(first.txid)).length, 1);
    const display = await detail(first.id);
    assert.equal(display.code, brCode);
    assert.equal(display.image, qrImage);
    const payer = await fetch(origin + display.paymentPath);
    const html = await payer.text();
    assert.equal(payer.status, 200);
    assert.match(html, /Pagamento Pix/);
    assert.doesNotMatch(html, /Cliente Pix 101|qa-secret/);
    const tampered = display.paymentPath.slice(0, -1) + (display.paymentPath.endsWith('a') ? 'b' : 'a');
    assert.equal((await fetch(origin + tampered)).status, 404);
    if (await checkPixUi(origin, owner)) t.diagnostic('Fluxo administrativo, QR e página de pagamento em Chrome e WebKit nos temas claro e escuro.');
    const payment = bank.receive(first.txid, '7.00', '0.12');
    const postWebhook = async (item, authorized = true) => {
      const body = { pix: [item] };
      const at = String(Math.floor(Date.now() / 1000));
      const sig = createHmac('sha256', Buffer.from(hook, 'hex')).update(at + '.' + JSON.stringify(body)).digest('hex');
      return api(issueRoute + '/webhook', null, body, { 'x-ar-efi-time': at, 'x-ar-efi-signature': authorized ? sig : 'f'.repeat(64) });
    };
    assert.equal((await postWebhook(payment, false)).status, 401);
    const pending = await detail(first.id);
    assert.equal(pending.payments.length, 0);
    portal = createHttps({ cert: tls.cert, key: tls.key }, (request, response) => {
      const upstream = requestHttp({ hostname: '127.0.0.1', port, path: request.url, method: request.method, headers: request.headers }, res => {
        response.writeHead(res.statusCode, res.headers); res.pipe(response);
      });
      upstream.on('error', () => response.destroy());
      request.pipe(upstream);
    });
    const relayTarget = 'https://127.0.0.1:' + await listen(portal) + issueRoute + '/webhook';
    const relayPort = Number(process.env.AR_GESTOR_PIX_TEST_RELAY_PORT || 33640);
    relay = spawn(process.execPath, ['scripts/efi-pix-webhook-relay.mjs'], {
      cwd: repo, windowsHide: true, env: {
        ...env, EFI_PIX_RELAY_TLS_CERT_PATH: join(directory, 'server.crt'), EFI_PIX_RELAY_TLS_KEY_PATH: join(directory, 'server.key'),
        EFI_PIX_RELAY_CA_PATH: tls.root, EFI_PIX_RELAY_PORT: String(relayPort), EFI_PIX_RELAY_BIND: '127.0.0.1',
        EFI_PIX_RELAY_TARGET: relayTarget, NODE_EXTRA_CA_CERTS: tls.root,
      },
    });
    for (const stream of [relay.stdout, relay.stderr]) stream.on('data', bytes => { logs = (logs + bytes.toString()).slice(-5000); });
    const pfx = await readFile(tls.p12);
    const callRelay = (path, data, withCert) => new Promise(resolve => {
      const body = JSON.stringify(data);
      const req = requestHttps({ hostname: '127.0.0.1', port: relayPort, path, method: 'POST', ca: tls.ca,
        ...(withCert ? { pfx, passphrase: certificatePass } : {}), signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      }, response => { response.resume(); resolve(response.statusCode); });
      req.on('error', error => resolve(error.code ?? 'TLS recusado'));
      req.end(body);
    });
    let relayReady = false;
    for (let n = 0; n < 40 && relay.exitCode === null; n++) {
      if (await callRelay('/efi', {}, true) === 200) { relayReady = true; break; }
      await delay(250);
    }
    assert.equal(relayReady, true, logs);
    assert.equal(typeof await callRelay('/efi/pix', { pix: [payment] }, false), 'string');
    const spoofedAmount = { ...payment, valor: '9.99' };
    assert.deepEqual(await Promise.all([
      postWebhook(spoofedAmount).then(res => res.status), callRelay('/efi/pix', { pix: [spoofedAmount] }, true),
    ]), [200, 200]);
    async function cronRun() {
      const result = await api(jobRoute, null, {}, { 'x-ar-automation-secret': cron });
      assert.equal(result.status, 200, JSON.stringify(result.body) + logs);
      return result;
    }
    async function until(check) {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const data = await check();
        if (data) return data;
        await cronRun();
        await delay(200);
      }
      assert.fail('O Pix não chegou ao estado esperado. ' + logs);
    }
    const confirmed = await until(async () => {
      const data = await detail(first.id);
      return data.payments[0]?.state === 'applied' ? data : null;
    });
    assert.equal(confirmed.payments.length, 1);
    assert.equal(confirmed.payments[0].feeCents, 12);
    assert.equal(confirmed.payments[0].netCents, 688);
    assert.equal(confirmed.code, null);
    assert.ok(bank.paths.some(row => row[1] === '/v2/pix/' + payment.endToEndId && row[2]));
    const [[firstClient]] = await conn.execute('SELECT due_date FROM clients WHERE id=101');
    assert.equal(firstClient.due_date, addMonthsToDateKey(dues.get(101), 1));
    const [[reminder]] = await conn.execute("SELECT state FROM whatsapp_collection_messages WHERE event_key='qa-pix-due'");
    assert.equal(reminder.state, 'canceled');
    await until(async () => {
      const [rows] = await conn.execute("SELECT d.state FROM operational_push_deliveries d JOIN operational_notifications n ON n.id=d.notification_id " +
        "WHERE n.organization_id=11 AND n.event_key=?", ['payment:' + confirmed.payments[0].receiptId]);
      return rows.length === 1 && rows[0].state === 'accepted';
    });
    assert.ok(captured.some(path => path.endsWith('-pix-owner')));
    const readFeed = cookie => api('/api/notifications?v=3&view=payment', cookie);
    assert.equal((await readFeed(owner)).body.items.filter(item => item.title === 'Pagamento Pix recebido').length, 1);
    assert.equal((await readFeed(member)).body.items.filter(item => item.title === 'Pagamento Pix recebido').length, 0);
    assert.equal((await readFeed(other)).body.items.filter(item => item.title === 'Pagamento Pix recebido').length, 0);
    const [[revenue]] = await conn.execute("SELECT COUNT(*) AS total, SUM(amount) AS gross FROM financial_transactions WHERE source='efi_pix_payment' AND client_id=101");
    assert.deepEqual([revenue.total, revenue.gross], [1, 7]);
    const [bankEntries] = await conn.execute("SELECT d.account_id,t.amount,t.type FROM financial_transactions t JOIN finance_entry_details d ON d.transaction_id=t.id WHERE t.id IN (?,?)",
      [confirmed.payments[0].receiptId, confirmed.payments[0].feeId]);
    assert.equal(bankEntries.length, 2);
    assert.ok(bankEntries.every(row => row.account_id === 11));
    assert.equal(Math.round(bankEntries.reduce((net, row) => net + (row.type === 'income' ? row.amount : -row.amount), 0) * 100), 688);
    t.diagnostic('Callback duplicado e valor adulterado foram resolvidos por uma única baixa bancária, renovação, tarifa, cancelamento de lembrete e notificação.');

    const second = await issue(102);
    bank.receive(second.txid, '7.00');
    await conn.execute("UPDATE efi_pix_charges SET next_check_at='2001-01-01' WHERE id=?", [second.id]);
    const polled = await until(async () => {
      const data = await detail(second.id);
      return data.payments.length ? data.payments[0] : null;
    });
    assert.equal(polled.feeCents, null);
    assert.equal(polled.netCents, null);
    const fee = { action: 'fee', id: polled.id, amount: '0.07', date: today, reference: 'Extrato QA', confirmed: true };
    assert.equal((await pix(fee)).status, 200);
    assert.equal((await pix(fee)).status, 200);
    assert.equal((await pix({ ...fee, amount: '0.08' })).status, 409);
    assert.equal((await detail(second.id)).payments[0].netCents, 693);

    const third = await issue(103);
    const disputed = bank.receive(third.txid, '6.00');
    assert.equal((await pix({ action: 'refresh', id: third.id })).status, 200);
    const review = await detail(third.id);
    assert.equal(review.status, 'review');
    assert.equal(review.payments[0].receiptId, null);
    const credit = await pix({ action: 'reconcile', id: third.id, reference: disputed.endToEndId,
      bookWithoutRenewal: true, confirmed: true });
    assert.equal(credit.status, 200, JSON.stringify(credit.body));
    assert.equal((await detail(third.id)).payments[0].state, 'unallocated');
    assert.equal((await conn.execute('SELECT due_date FROM clients WHERE id=103'))[0][0].due_date, today);

    const fourth = await issue(104);
    assert.equal((await pix({ action: 'cancel', id: fourth.id })).status, 400);
    assert.equal((await pix({ action: 'cancel', id: fourth.id, confirmed: true })).body.status, 'canceled');
    assert.equal(bank.charges.get(fourth.txid).status, 'REMOVIDA_PELO_USUARIO_RECEBEDOR');
    const fifth = await issue(105);
    bank.charges.get(fifth.txid).calendario = { criacao: new Date(Date.now() - 3_600_000).toISOString(), expiracao: 60 };
    assert.equal((await pix({ action: 'refresh', id: fifth.id })).body.status, 'expired');

    const sixth = await issue(106);
    const subscription = { action: 'renew', clientId: 106, expectedDueDate: today };
    const plan = await api('/api/clients/subscription', owner, { ...subscription, stage: 'preview' });
    assert.equal(plan.status, 200, JSON.stringify(plan.body));
    const manual = await api('/api/clients/subscription', owner, { ...subscription, stage: 'commit', previewToken: plan.body.token, requestId: randomUUID() });
    assert.equal(manual.status, 200, JSON.stringify(manual.body));
    bank.receive(sixth.txid, '7.00');
    assert.equal((await pix({ action: 'refresh', id: sixth.id })).body.status, 'review');
    assert.equal((await detail(sixth.id)).payments[0].receiptId, null);
    assert.equal((await conn.execute('SELECT due_date FROM clients WHERE id=106'))[0][0].due_date, addMonthsToDateKey(today, 1));
    assert.ok(bank.paths.every(([method, path]) => !path.includes('/devolucao') && !path.includes('/send') && ['GET', 'POST', 'PUT', 'PATCH'].includes(method)));
    t.diagnostic('Consulta periódica sem callback, tarifa efetiva do extrato, expiração, cancelamento e conflito com pagamento manual passaram.');
  } finally {
    if (relay?.exitCode === null) { relay.kill(); await once(relay, 'exit').catch(() => undefined); }
    if (app?.exitCode === null) { app.kill(); await once(app, 'exit').catch(() => undefined); }
    for (const server of [bank?.server, push, portal].filter(Boolean)) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await conn?.end();
    if (created) await admin.query('DROP DATABASE ' + name);
    await admin.end();
    if (resolve(directory).startsWith(resolve(tmpdir()) + sep + 'ar-pix-qa-')) await rm(directory, { recursive: true, force: true });
  }
});
