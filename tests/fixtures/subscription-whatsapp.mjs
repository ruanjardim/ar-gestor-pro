import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, options);
  if (url.origin !== 'https://graph.facebook.com' || !url.pathname.endsWith('/999999/messages') || options?.method !== 'POST') {
    throw new Error('Conexões externas estão desativadas neste teste.');
  }
  const id = `wamid.qa-${randomUUID()}`;
  await appendFile(process.env.AR_BILLING_CAPTURE_FILE, JSON.stringify({ id, payload: JSON.parse(options.body) }) + '\n');
  return Response.json({ messages: [{ id }] });
};
