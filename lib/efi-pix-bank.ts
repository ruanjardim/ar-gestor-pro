import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import https from 'node:https';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { efiPixHosts, efiRandomKey, efiObject, efiScopes, type EfiEnvironment } from '@/lib/efi-pix-rules';

export class EfiPixError extends Error {
  constructor(message: string, public status = 400, public stage = 'request') { super(message); }
}

export type EfiPixConfig = {
  environment: EfiEnvironment; organizationId: number; accountId: number; merchantKey: string; keyDigest: string;
  clientId: string; clientSecret: string; p12Path: string; passphrase?: string; linkSecret: string; webhookSecret?: string; webhookUrl?: string;
};
const bankTimeout = 4_500;
const maxResponseBytes = 384 * 1024;
const int = (value: string | undefined) => /^\d{1,10}$/.test(value ?? '') && Number(value) > 0 && Number(value) <= 2_147_483_647 ? Number(value) : 0;
const env = (key: string) => process.env[key]?.trim() || '';
const validSecret = (value: string) => /^[a-f0-9]{64}$/i.test(value);

export function efiPixConfig(organizationId?: number): EfiPixConfig | null {
  const configuredOrg = int(env('EFI_PIX_ORGANIZATION_ID'));
  const enable = env('EFI_PIX_ENABLED');
  const whenReady = enable === 'when-ready' && env('EFI_PIX_ENV') === 'sandbox'
    && env('EFI_PIX_ALLOW_PRODUCTION') === 'false' && /^https:\/\/[a-z0-9-]+\.hostingersite\.com$/.test(env('AR_GESTOR_AUTOMATION_ORIGIN'));
  if ((enable !== 'true' && !whenReady) || (organizationId !== undefined && configuredOrg !== organizationId)) return null;
  const environment = env('EFI_PIX_ENV') || 'sandbox';
  if (environment !== 'sandbox' && (environment !== 'production' || env('EFI_PIX_ALLOW_PRODUCTION') !== 'true')) {
    throw new EfiPixError('Selecione um ambiente autorizado para a integração Pix.', 503, 'environment');
  }
  if (environment === 'sandbox') {
    let database = env('DB_NAME');
    try { if (env('DATABASE_URL')) database = decodeURIComponent(new URL(env('DATABASE_URL')).pathname.slice(1)); }
    catch { database = ''; }
    if (!database || database !== env('EFI_PIX_SANDBOX_DATABASE')) {
      throw new EfiPixError('A homologação Pix exige o banco de testes indicado na configuração.', 503, 'database');
    }
  }
  const merchantKey = env('EFI_PIX_KEY').toLowerCase();
  const clientId = env('EFI_PIX_CLIENT_ID');
  const clientSecret = env('EFI_PIX_CLIENT_SECRET');
  const accountId = int(env('EFI_PIX_ACCOUNT_ID'));
  const p12Path = env('EFI_PIX_P12_PATH');
  const linkSecret = env('EFI_PIX_LINK_SECRET');
  const webhookSecret = env('EFI_PIX_WEBHOOK_SECRET');
  const webhookUrl = env('EFI_PIX_WEBHOOK_PUBLIC_URL');
  if (whenReady && (!clientId || !clientSecret || !merchantKey || !isAbsolute(p12Path) || !existsSync(p12Path))) return null;
  if (!configuredOrg || !accountId || !efiRandomKey(merchantKey) || !clientId || !clientSecret
    || !isAbsolute(p12Path) || !/\.(p12|pfx)$/i.test(p12Path) || !validSecret(linkSecret)
    || (webhookSecret && (!validSecret(webhookSecret) || webhookSecret === linkSecret))) {
    throw new EfiPixError('Confira a empresa, a conta financeira, as credenciais e o certificado Pix no servidor.', 503, 'configuration');
  }
  if (webhookUrl && (!webhookSecret || !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d{1,5})?\/efi$/i.test(webhookUrl))) {
    throw new EfiPixError('Configure uma URL HTTPS dedicada ao relay mTLS Pix.', 503, 'configuration');
  }
  return {
    environment, organizationId: configuredOrg, merchantKey, accountId, clientId, clientSecret, p12Path,
    passphrase: process.env.EFI_PIX_P12_PASSPHRASE, linkSecret, webhookSecret: webhookSecret || undefined, webhookUrl: webhookUrl || undefined,
    keyDigest: createHash('sha256').update(environment + ':' + merchantKey).digest('hex'),
  };
}

export function requireEfiPixConfig(organizationId: number) {
  const config = efiPixConfig(organizationId);
  if (!config) throw new EfiPixError('A integração Pix ainda está desativada para esta empresa.', 503, 'disabled');
  return config;
}

export function pixSignature(secret: string, content: string | Buffer) {
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(content).digest('hex');
}

export function validPixSignature(expected: string, actual: string) {
  return /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

async function certificate(config: EfiPixConfig) {
  try {
    const file = await realpath(config.p12Path);
    const insideApp = relative(resolve(process.cwd()), file);
    const info = await stat(file);
    if (insideApp !== '..' && !insideApp.startsWith('..' + sep) && !isAbsolute(insideApp)) throw new Error();
    if (!info.isFile() || info.size < 1 || info.size > 65_536 || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error();
    return await readFile(file);
  } catch {
    throw new EfiPixError('Certificado Pix indisponível. Confira o arquivo privado e suas permissões.', 503, 'certificate');
  }
}

type BankMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';
type AuthToken = { accessToken: string; scopes: string[]; expiresAt: number };
let issuedToken: { fingerprint: string; token: Promise<AuthToken> } | undefined;

export async function efiBank(config: EfiPixConfig) {
  const pfx = await certificate(config);
  const fingerprint = createHash('sha256').update(config.environment).update(config.clientId).update(config.clientSecret)
    .update(config.passphrase ?? '').update(pfx).digest('hex');
  function request(method: BankMethod, path: string, authorization: string, body?: Record<string, unknown>) {
    const payload = body ? Buffer.from(JSON.stringify(body)) : undefined;
    return new Promise<Record<string, unknown>>((resolveResponse, reject) => {
      const failure = () => new EfiPixError('Não foi possível estabelecer a conexão mTLS com a Efí.', 503, 'transport');
      try {
        const req = https.request({
          hostname: efiPixHosts[config.environment], port: 443, path, method, pfx, passphrase: config.passphrase,
          minVersion: 'TLSv1.2', rejectUnauthorized: true, signal: AbortSignal.timeout(bankTimeout), agent: false,
          headers: { Accept: 'application/json', Authorization: authorization,
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) },
        }, (res) => {
          const status = res.statusCode ?? 502;
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxResponseBytes) {
              res.destroy();
              reject(new EfiPixError('A resposta da Efí ultrapassou o limite esperado.', 502, 'bank'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('error', () => reject(failure()));
          res.on('end', () => {
            const ok = status >= 200 && status < 300;
            let result: Record<string, unknown> = {};
            try { if (size) result = efiObject(JSON.parse(Buffer.concat(chunks, size).toString('utf8'))); }
            catch {
              if (ok) { reject(new EfiPixError('A Efí retornou uma resposta inválida.', 502, 'bank')); return; }
            }
            if (ok) { resolveResponse(result); return; }
            const missing = status === 404 || (status === 400 && ['cobranca_nao_encontrada', 'pix_nao_encontrado', 'webhook_nao_encontrado'].some(code => code === result.nome));
            reject(new EfiPixError(
              missing ? 'Registro ainda indisponível na Efí.'
                : status === 401 || status === 403 ? 'A Efí recusou as credenciais ou o escopo desta operação.'
                : status === 429 ? 'A Efí atingiu o limite de consultas. A integração tentará novamente.'
                : 'A Efí não concluiu esta solicitação.',
              missing ? 404 : status, path === '/oauth/token' ? 'oauth' : 'bank',
            ));
          });
        });
        req.on('error', () => reject(failure()));
        req.end(payload);
      } catch { reject(failure()); }
    });
  }

  async function token(): Promise<AuthToken> {
    if (issuedToken?.fingerprint === fingerprint) {
      const current = await issuedToken.token;
      if (current.expiresAt > Date.now() + 30_000) return current;
    }
    const obtaining = request('POST', '/oauth/token', 'Basic ' + Buffer.from(config.clientId + ':' + config.clientSecret).toString('base64'),
      { grant_type: 'client_credentials' }).then(raw => {
      const { access_token: accessToken, expires_in: seconds, scope } = raw;
      if (typeof accessToken !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(accessToken)
        || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || typeof scope !== 'string') {
        throw new EfiPixError('A Efí não retornou uma autorização OAuth válida.', 502, 'oauth');
      }
      return { accessToken, scopes: scope.split(/\s+/).filter(Boolean), expiresAt: Date.now() + Math.min(seconds, 7200) * 1000 };
    }).catch(error => {
      if (issuedToken?.token === obtaining) issuedToken = undefined;
      throw error;
    });
    issuedToken = { fingerprint, token: obtaining };
    return obtaining;
  }

  async function call(method: BankMethod, path: string, body?: Record<string, unknown>) {
    const authorization = await token();
    try { return await request(method, path, 'Bearer ' + authorization.accessToken, body); }
    catch (error) {
      if (!(error instanceof EfiPixError) || error.status !== 401) throw error;
      if (issuedToken?.fingerprint === fingerprint) issuedToken = undefined;
      return request(method, path, 'Bearer ' + (await token()).accessToken, body);
    }
  }

  return {
    call,
    async scopes() {
      const { scopes } = await token();
      return { required: [...efiScopes], missing: efiScopes.filter(scope => !scopes.includes(scope)),
        webhook: scopes.includes('webhook.read') && scopes.includes('webhook.write'),
        reports: scopes.includes('gn.reports.read') && scopes.includes('gn.reports.write'),
        fixedDue: scopes.includes('cobv.read') && scopes.includes('cobv.write'),
        extraMovement: ['pix.write', 'pix.send', 'gn.qrcodes.pay'].filter(scope => scopes.includes(scope)),
      };
    },
  };
}

export type EfiBank = Awaited<ReturnType<typeof efiBank>>;
