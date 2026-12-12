import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { collectionTemplates } from '../../lib/whatsapp-collection-rules.ts';

const realFetch = globalThis.fetch;
const throttled = new Set();
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, options);
  if (url.origin !== 'https://graph.facebook.com') {
    throw new Error('Conexões externas estão desativadas neste teste.');
  }
  if (url.pathname.endsWith('/888888/phone_numbers')) return Response.json({ data: [{ id: '999999', display_phone_number: '+55 21 95555-0999' }] });
  if (url.pathname.endsWith('/888888/subscribed_apps')) return Response.json({ data: [{ whatsapp_business_api_data: { id: '777777' } }] });
  if (url.pathname.endsWith('/888888/message_templates')) {
    const template = Object.values(collectionTemplates).find(item => item.name === url.searchParams.get('name'));
    return Response.json({ data: template ? [{ name: template.name, category: 'UTILITY', language: 'pt_BR', status: 'APPROVED',
      components: [{ type: 'BODY', text: template.body }] }] : [] });
  }
  if (!url.pathname.endsWith('/999999/messages') || options?.method !== 'POST') throw new Error('Caminho inesperado na Meta simulada.');
  const payload = JSON.parse(options.body);
  const id = `wamid.qa-${randomUUID()}`;
  await appendFile(process.env.AR_BILLING_CAPTURE_FILE, JSON.stringify({ id, payload }) + '\n');
  if (payload.to.endsWith('0902')) throw new TypeError('Conexão interrompida após receber a mensagem.');
  if (payload.to.endsWith('0903') && !throttled.has(payload.to)) {
    throttled.add(payload.to);
    return Response.json({ error: { code: 130429 } }, { status: 429, headers: { 'Retry-After': '120' } });
  }
  return Response.json({ messages: [{ id }] });
};
