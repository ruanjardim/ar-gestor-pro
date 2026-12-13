import { spawnSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createSecureContext } from 'node:tls';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const seedSlug = 'ar-gestor-efi-homologacao';
const email = 'operador@ar-gestor-homologacao.invalid';
const dbName = process.env.EFI_PIX_SANDBOX_DATABASE || '';
const password = process.env.AR_EFI_HOMOLOG_ADMIN_PASSWORD || '';
const origin = process.env.AR_GESTOR_AUTOMATION_ORIGIN || '';
const validOrigin = /^https:\/\/[a-z0-9-]+\.hostingersite\.com$/.test(origin);
if (!validOrigin || process.env.EFI_PIX_ENV !== 'sandbox' || process.env.EFI_PIX_ALLOW_PRODUCTION !== 'false'
  || !/^u\d+_efi_[a-z0-9_]+$/.test(dbName) || password.length < 24
  || process.env.EFI_PIX_ORGANIZATION_ID !== '1' || process.env.EFI_PIX_ACCOUNT_ID !== '1') {
  throw new Error('As rotinas de teste Pix exigem um aplicativo e banco exclusivos da homologação.');
}

const domain = new URL(origin).hostname;
const certificate = process.env.EFI_PIX_P12_PATH || '';
const privateFolder = join(homedir(), 'domains', domain, 'efi-pix-private');
if (certificate !== join(privateFolder, 'homologacao.p12')) throw new Error('Caminho de certificado fora da homologação.');

function connectionConfig() {
  const uri = process.env.DATABASE_URL;
  const url = uri ? new URL(uri) : null;
  const host = url?.hostname ?? process.env.DB_HOST;
  const schema = url ? decodeURIComponent(url.pathname.slice(1)) : process.env.DB_NAME;
  if (schema !== dbName || !['127.0.0.1', 'localhost'].includes(host)) throw new Error('Banco de homologação divergente.');
  if (url) {
    if (url.protocol !== 'mysql:') throw new Error('Banco de homologação inválido.');
    return { uri };
  }
  return { host, port: Number(process.env.DB_PORT || 3306), database: dbName, user: process.env.DB_USER, password: process.env.DB_PASSWORD };
}

const formatDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });

async function preparePrivateFolder() {
  const parent = await realpath(dirname(privateFolder));
  if (parent !== dirname(privateFolder)) throw new Error('Pasta de hospedagem inesperada.');
  await mkdir(privateFolder, { mode: 0o700, recursive: true });
  const folder = await lstat(privateFolder);
  if (!folder.isDirectory() || folder.uid !== process.getuid()) throw new Error('Pasta privada Pix inválida.');
  if ((folder.mode & 0o777) !== 0o700) await chmod(privateFolder, 0o700);
  const modes = await lstat(privateFolder);
  let file;
  try { file = await lstat(certificate); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const result = { folder: (modes.mode & 0o777).toString(8), certificate: file ? 'available' : 'awaiting-upload' };
  if (file) {
    if (!file.isFile() || file.uid !== process.getuid() || file.size > 65_536) throw new Error('Arquivo de certificado Pix inválido.');
    if ((file.mode & 0o777) !== 0o600) await chmod(certificate, 0o600);
    result.file = ((await lstat(certificate)).mode & 0o777).toString(8);
    try {
      createSecureContext({ pfx: await readFile(certificate), passphrase: process.env.EFI_PIX_P12_PASSPHRASE });
      result.certificate = 'readable';
    } catch { result.certificate = 'invalid-or-password-required'; }
  }
  return result;
}

async function baseSchema(connection) {
  const directory = new URL('../drizzle/', import.meta.url);
  const files = (await readdir(directory)).filter(file => /^000[0-6]_.+\.sql$/.test(file)).sort();
  if (files.length !== 7) throw new Error('Migrações base indisponíveis.');
  for (const file of files) {
    const statements = (await readFile(new URL(file, directory), 'utf8')).split('--> statement-breakpoint');
    for (const part of statements) {
      const statement = part.trim();
      if (!statement) continue;
      try { await connection.query(statement); }
      catch (error) {
        // Additive DDL can already exist if a previous bootstrap stopped before recording readiness.
        if (!['ER_TABLE_EXISTS_ERROR', 'ER_DUP_KEYNAME', 'ER_DUP_FIELDNAME', 'ER_FK_DUP_NAME'].includes(error?.code)) throw error;
      }
    }
  }
}

async function prepareDatabase() {
  const connection = await mysql.createConnection(connectionConfig());
  const lock = 'ar_efi_sandbox_' + dbName;
  let acquired = false;
  try {
    const [[session]] = await connection.query('SELECT DATABASE() AS name, GET_LOCK(?, 0) AS acquired', [lock]);
    acquired = Number(session?.acquired) === 1;
    if (session?.name !== dbName) throw new Error('Banco não autorizado.');
    if (!acquired) return 'running';
    const [[registry]] = await connection.query(
      "SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='organizations'",
    );
    if (Number(registry.total)) {
      const [companies] = await connection.query('SELECT id, slug FROM organizations LIMIT 2');
      if (companies.length && (companies.length !== 1 || companies[0].slug !== seedSlug || companies[0].id !== 1)) {
        throw new Error('O banco já contém registros de outra empresa.');
      }
    }
    await connection.query('CREATE TABLE IF NOT EXISTS ar_efi_homologation_setup (stage varchar(15) PRIMARY KEY)');
    const [done] = await connection.query("SELECT stage FROM ar_efi_homologation_setup WHERE stage='ready'");
    if (done.length) return 'ready';
    await baseSchema(connection);
    const migration = spawnSync(process.execPath, [fileURLToPath(new URL('./run-migrations.mjs', import.meta.url))], {
      env: process.env, encoding: 'utf8', timeout: 65_000, windowsHide: true,
    });
    if (migration.status !== 0) throw new Error('Falha nas migrações da homologação.');
    const date = new Date();
    const stamp = date.toISOString();
    const due = formatDate.format(date);
    const salt = randomBytes(16);
    const hash = ['pbkdf2', 100_000, salt.toString('base64'), pbkdf2Sync(password, salt, 100_000, 32, 'sha256').toString('base64')].join('$');
    await connection.beginTransaction();
    await connection.query("INSERT INTO organizations (id,name,slug,created_at) VALUES (1,'AR Gestor Pro Homologação',?,?)", [seedSlug, stamp]);
    await connection.query(
      "INSERT INTO users (id,organization_id,finance_access,name,email,password_hash,role,created_at) VALUES (1,1,true,'Operador de homologação',?,?,'master',?)",
      [email, hash, stamp],
    );
    await connection.query("INSERT INTO finance_accounts (id,organization_id,name,kind) VALUES (1,1,'Efí Homologação','bank')");
    await connection.query(
      "INSERT INTO clients (id,organization_id,name,phone,observation,due_date,amount) VALUES (1,1,'Pix teste · confirmar','','Cliente fictício',?,7), (2,1,'Pix teste · pendente','','Cliente fictício',?,12)",
      [due, due],
    );
    await connection.query("INSERT INTO ar_efi_homologation_setup VALUES ('ready')");
    await connection.commit();
    return 'ready';
  } finally {
    if (acquired) await connection.query('SELECT RELEASE_LOCK(?)', [lock]);
    await connection.end();
  }
}

async function sandboxCases() {
  async function request(path, body, cookie) {
    const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(20_000),
      method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await response.json();
    if (!response.ok) throw new Error('Teste Pix retornou HTTP ' + response.status + ' em ' + path.split('?')[0] + '.');
    return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const { cookie } = await request('/api/auth', { email, password });
  if (!cookie?.startsWith('ar_session=')) throw new Error('Sessão de homologação indisponível.');
  const route = '/api/finance/pix';
  const { value: summary } = await request(route, null, cookie);
  if (summary.environment !== 'sandbox' || summary.relayConfigured) throw new Error('O teste exige sandbox com consulta periódica.');
  const { value: grants } = await request(route, { action: 'diagnose' }, cookie);
  if (!grants.online || grants.missing?.length || grants.webhookStatus !== 'polling') throw new Error('Credenciais, escopos ou modo de consulta ainda não validados.');
  const { value: data } = await request('/api/data', null, cookie);
  const cases = [];
  for (const id of [2, 1]) {
    const scenario = data.clients.find(item => item.id === id);
    if (!scenario || scenario.amount !== (id === 1 ? 7 : 12)) throw new Error('Cadastro fictício divergente.');
    const { value: history } = await request(route + '?client=' + id, null, cookie);
    const [saved] = history.charges;
    const charge = saved ?? (await request(route, { action: 'create', clientId: id, dueDate: scenario.dueDate }, cookie)).value;
    const { value: detail } = await request(route + '?charge=' + charge.id, null, cookie);
    cases.push({ clientId: id, chargeId: charge.id, status: detail.status, qr: Boolean(detail.code && detail.image),
      receipts: detail.payments.length, dueDate: scenario.dueDate });
  }
  console.log(JSON.stringify({ efiSandbox: 'cases', authenticated: true, cronOnly: true, cases }));
}

try {
  const privateStatus = await preparePrivateFolder();
  const database = await prepareDatabase();
  const bankFieldsPresent = Boolean(process.env.EFI_PIX_CLIENT_ID && process.env.EFI_PIX_CLIENT_SECRET && process.env.EFI_PIX_KEY);
  console.log(JSON.stringify({ efiSandbox: database, ...privateStatus, bankFieldsPresent }));
  if (database === 'ready') {
    if (process.argv.includes('--smoke')) await sandboxCases();
    else if (!process.argv.includes('--prepare-only')) await import('./run-billing-push.mjs');
  }
} catch (error) {
  const safe = error instanceof Error && /^[A-Za-zÀ-ž][A-Za-zÀ-ž 0-9?.\-/]{1,150}$/.test(error.message) ? error.message : 'Confira a preparação da homologação.';
  console.error('[efi-sandbox] ' + safe);
  process.exitCode = 1;
}
