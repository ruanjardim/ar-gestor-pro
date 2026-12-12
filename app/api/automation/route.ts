import { validBillingCronSecret } from '@/lib/billing-push-transport';
import { runWhatsAppCollectionsJob } from '@/lib/whatsapp-collections';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!validBillingCronSecret(request.headers.get('x-ar-automation-secret'))) return Response.json({ error: 'Não autorizado.' }, { status: 401 });
  try { return Response.json({ ok: true, whatsapp: await runWhatsAppCollectionsJob() }); }
  catch {
    console.error('[whatsapp] Falha ao processar a fila.');
    return Response.json({ error: 'Fila de cobranças indisponível.' }, { status: 503 });
  }
}
