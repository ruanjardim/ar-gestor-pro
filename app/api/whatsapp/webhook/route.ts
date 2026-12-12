import { createHmac, timingSafeEqual } from 'node:crypto';
import { ensureWhatsAppCollectionSchema } from '@/db';
import { recordCollectionOptOut, updateCollectionDelivery } from '@/lib/whatsapp-collection-webhook';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const maxBodyBytes = 3 * 1024 * 1024;
const id = (value: unknown): value is string => typeof value === 'string' && /^\d{5,32}$/.test(value);
const objects = (value: unknown) => Array.isArray(value)
  ? value.filter((item): item is Record<string, unknown> => item && typeof item === 'object' && !Array.isArray(item)) : [];

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const expected = Buffer.from(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() || '');
  const actual = Buffer.from(searchParams.get('hub.verify_token') || '');
  const challenge = searchParams.get('hub.challenge');
  if (!expected.length) return new Response('Webhook não configurado.', { status: 503 });
  if (searchParams.get('hub.mode') === 'subscribe' && challenge && /^[\w-]{1,256}$/.test(challenge)
    && expected.length === actual.length && timingSafeEqual(expected, actual)) {
    return new Response(challenge, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  return new Response('Verificação recusada.', { status: 403 });
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}

export async function POST(request: Request) {
  const secret = process.env.META_APP_SECRET?.trim();
  const signature = request.headers.get('x-hub-signature-256') || '';
  if (!secret) return new Response('Assinatura do webhook não configurada.', { status: 503 });
  if (!/^sha256=[a-f\d]{64}$/i.test(signature)) return new Response('Assinatura inválida.', { status: 401 });
  if (Number(request.headers.get('content-length')) > maxBodyBytes) return new Response('Evento muito grande.', { status: 413 });
  const raw = await readBody(request);
  if (raw === null) return new Response('Evento muito grande.', { status: 413 });
  if (!timingSafeEqual(createHmac('sha256', secret).update(raw).digest(), Buffer.from(signature.slice(7), 'hex'))) {
    return new Response('Assinatura inválida.', { status: 401 });
  }
  let payload: { object?: unknown; entry?: unknown };
  try { payload = JSON.parse(raw.toString('utf8')); }
  catch { return new Response('JSON inválido.', { status: 400 }); }
  if (payload?.object !== 'whatsapp_business_account') return Response.json({ ok: true });
  if (!await ensureWhatsAppCollectionSchema()) return new Response('Processamento indisponível.', { status: 503 });
  try {
    for (const entry of objects(payload.entry)) {
      if (!id(entry.id)) continue;
      for (const change of objects(entry.changes)) {
        if (change.field !== 'messages') continue;
        const value = change.value as { metadata?: { phone_number_id?: unknown }; statuses?: unknown; messages?: unknown } | null;
        const phoneNumberId = value?.metadata?.phone_number_id;
        if (!id(phoneNumberId)) continue;
        const sender = { phoneNumberId, businessAccountId: entry.id };
        for (const status of objects(value?.statuses)) await updateCollectionDelivery(sender, status);
        for (const message of objects(value?.messages)) await recordCollectionOptOut(sender, message);
      }
    }
    return Response.json({ ok: true });
  } catch {
    console.error('[whatsapp] Falha ao processar evento assinado.');
    return new Response('Processamento indisponível.', { status: 503 });
  }
}
