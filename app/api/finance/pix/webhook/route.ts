import { after } from 'next/server';
import { EfiPixError, efiPixConfig, pixSignature, validPixSignature } from '@/lib/efi-pix-bank';
import { readEfiBody } from '@/lib/efi-pix-request';
import { acceptEfiWebhook, runEfiPixJob } from '@/lib/efi-pix-service';
import { runOperationalPushJob } from '@/lib/operational-push';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const config = efiPixConfig();
    if (!config?.webhookSecret) return new Response(null, { status: 404 });
    const sentAt = request.headers.get('x-ar-efi-time') ?? '';
    const signature = request.headers.get('x-ar-efi-signature') ?? '';
    if (!/^\d{10}$/.test(sentAt) || Math.abs(Date.now() / 1000 - Number(sentAt)) > 300) return new Response(null, { status: 401 });
    const raw = await readEfiBody(request, 65_536);
    const expected = pixSignature(config.webhookSecret, Buffer.concat([Buffer.from(sentAt + '.'), raw]));
    if (!validPixSignature(expected, signature)) return new Response(null, { status: 401 });
    const accepted = await acceptEfiWebhook(config, JSON.parse(raw.toString('utf8')) as unknown);
    if (accepted) after(async () => {
      try {
        await runEfiPixJob();
        await runOperationalPushJob({ organizationId: config.organizationId });
      } catch { console.warn('[efi-pix] O callback será processado pelo próximo agendamento.'); }
    });
    return Response.json({ ok: true });
  } catch (error) {
    return new Response(null, { status: error instanceof EfiPixError ? error.status : error instanceof SyntaxError ? 400 : 503 });
  }
}
