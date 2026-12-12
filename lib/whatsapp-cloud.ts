import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import { whatsappConnections } from '@/db/schema';
import { decryptCredentials } from '@/lib/credentials';
import { collectionTemplateLanguage, collectionTemplates, type CollectionKind } from '@/lib/whatsapp-collection-rules';

export class WhatsAppCollectionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

type Credentials = { accessToken: string; phoneNumberId: string; businessAccountId: string };
const accountId = (value: string) => /^\d{5,32}$/.test(value);
const version = () => {
  const value = process.env.WHATSAPP_GRAPH_VERSION?.trim();
  return value && /^v\d{1,3}\.0$/.test(value) ? value : 'v25.0';
};
const graphUrl = (path: string) => new URL(`https://graph.facebook.com/${version()}/${path}`);

export function whatsappWebhookConfigured() {
  return Boolean(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() && process.env.META_APP_SECRET?.trim());
}

export async function officialWhatsAppCredentials(organizationId: number, db: Pick<Database, 'select'> = getDb()): Promise<Credentials | null> {
  if (process.env.WHATSAPP_ORGANIZATION_ID?.trim() === String(organizationId)) {
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim() ?? '';
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? '';
    const businessAccountId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() ?? '';
    return accessToken && accountId(phoneNumberId) && accountId(businessAccountId) ? { accessToken, phoneNumberId, businessAccountId } : null;
  }
  const [saved] = await db.select({ provider: whatsappConnections.provider, secret: whatsappConnections.secretData })
    .from(whatsappConnections).where(eq(whatsappConnections.organizationId, organizationId)).limit(1);
  if (saved?.provider !== 'meta') return null;
  const data = await decryptCredentials(saved.secret).catch(() => null);
  if (!data || !data.accessToken?.trim() || !accountId(data.phoneNumberId) || !accountId(data.businessAccountId)) return null;
  return { accessToken: data.accessToken.trim(), phoneNumberId: data.phoneNumberId, businessAccountId: data.businessAccountId };
}

export function whatsappConnectionDigest(credentials: Credentials) {
  return createHash('sha256').update(JSON.stringify([credentials, version(), process.env.META_APP_SECRET ?? ''])).digest('hex');
}

function graphHeaders(credentials: Credentials) {
  return { Authorization: `Bearer ${credentials.accessToken}` };
}

async function metaGet<T>(credentials: Credentials, path: string, query: Record<string, string>) {
  try {
    const url = graphUrl(path);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      headers: graphHeaders(credentials), signal: AbortSignal.timeout(8_000), cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw new WhatsAppCollectionError(`A Meta recusou a consulta (HTTP ${response.status}). Confira o token e as permissões da conta.`, 502);
    return await response.json() as T;
  } catch (error) {
    if (error instanceof WhatsAppCollectionError) throw error;
    throw new WhatsAppCollectionError('A Meta não respondeu à consulta. Tente verificar a conexão novamente.', 502);
  }
}

export async function verifyWhatsAppConnection(credentials: Credentials) {
  const account = credentials.businessAccountId;
  const phones = await metaGet<{ data?: Array<{ id: string; display_phone_number?: string }> }>(credentials, account + '/phone_numbers', {
    fields: 'id,display_phone_number', limit: '100',
  });
  const selected = phones.data?.find(phone => phone.id === credentials.phoneNumberId);
  if (!selected) throw new WhatsAppCollectionError('O número informado não pertence a esta conta do WhatsApp Business.');

  const apps = await metaGet<{ data?: Array<{ whatsapp_business_api_data?: { id: string } }> }>(credentials, account + '/subscribed_apps', {});
  const appId = process.env.META_APP_ID?.trim();
  if (!apps.data?.length || appId && !apps.data.some(app => app.whatsapp_business_api_data?.id === appId)) {
    throw new WhatsAppCollectionError('Vincule o aplicativo da Meta ao WhatsApp Business e inscreva o webhook no campo messages.');
  }
  const approvedTemplates = await Promise.all((Object.keys(collectionTemplates) as CollectionKind[]).map(async kind => {
    const template = collectionTemplates[kind];
    const { data } = await metaGet<{ data?: Array<{
      name: string; language: string; status: string; category: string; components?: Array<{ type: string; text?: string }>;
    }> }>(credentials, account + '/message_templates', { name: template.name, fields: 'name,language,status,category,components' });
    const candidate = data?.find(item => item.name === template.name && item.language === collectionTemplateLanguage
      && item.status === 'APPROVED' && item.category === 'UTILITY');
    const body = candidate?.components?.find(component => component.type === 'BODY')?.text;
    if (!body || candidate?.components?.some(component => !['BODY', 'FOOTER'].includes(component.type))) return null;
    const parameters = [...new Set([...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(match => Number(match[1])))];
    return parameters.length === template.samples.length && template.samples.every((_, index) => parameters.includes(index + 1)) ? kind : null;
  }));
  return { displayPhone: selected.display_phone_number?.slice(0, 40) ?? '', approvedTemplates: approvedTemplates.filter(kind => kind !== null) };
}

type SendResult =
  | { state: 'accepted'; id: string }
  | { state: 'retry' | 'failed' | 'uncertain'; reason: string; retryAfterSeconds?: number };
const explicitRateLimits = new Set([4, 80007, 130429, 131056]);

export async function sendOfficialWhatsApp(
  credentials: Credentials, to: string, kind: CollectionKind, values: string[], correlationId: string,
): Promise<SendResult> {
  const template = collectionTemplates[kind];
  if (values.length !== template.samples.length || values.some(value => !value.trim())) {
    return { state: 'failed', reason: 'Dados insuficientes para preencher o modelo aprovado.' };
  }
  try {
    const response = await fetch(graphUrl(credentials.phoneNumberId + '/messages'), {
      method: 'POST', headers: { ...graphHeaders(credentials), 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5_000), redirect: 'error',
      body: JSON.stringify({
        messaging_product: 'whatsapp', recipient_type: 'individual', type: 'template', to,
        biz_opaque_callback_data: correlationId,
        template: {
          name: template.name, language: { code: collectionTemplateLanguage },
          components: [{ type: 'body', parameters: values.map(value => ({ type: 'text', text: value.trim().replace(/\s+/g, ' ') })) }],
        },
      }),
    });
    const payload = await response.json().catch(() => null) as { messages?: Array<{ id: string }>; error?: { code?: number } } | null;
    const id = payload?.messages?.[0]?.id;
    if (response.ok && typeof id === 'string' && /^wamid\.[\w.=+-]{1,184}$/.test(id)) return { state: 'accepted', id };
    const code = payload?.error?.code;
    if (response.status === 429 || typeof code === 'number' && explicitRateLimits.has(code)) {
      const header = response.headers.get('retry-after');
      const seconds = header && /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header ?? '') - Date.now()) / 1000);
      return { state: 'retry', reason: 'Limite temporário de envio da Meta.', retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined };
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && typeof code === 'number') {
      return { state: 'failed', reason: `Envio recusado pela Meta (código ${code}).` };
    }
  } catch { /* Um timeout pode ocorrer depois que a Meta aceitou a mensagem. */ }
  return { state: 'uncertain', reason: 'O envio ficou sem confirmação da Meta. Aguardando retorno do webhook.' };
}
