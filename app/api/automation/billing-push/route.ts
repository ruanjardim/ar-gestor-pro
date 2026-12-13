import { BillingPushError } from '@/lib/billing-push';
import { runEfiPixJob } from '@/lib/efi-pix-service';
import { validBillingCronSecret } from '@/lib/billing-push-transport';
import { runOperationalPushJob } from '@/lib/operational-push';
import { runWhatsAppCollectionsJob } from '@/lib/whatsapp-collections';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!validBillingCronSecret(request.headers.get('x-ar-automation-secret'))) {
    return Response.json({ error: 'Não autorizado.' }, { status: 401 });
  }
  try {
    const [push, whatsapp, pix] = await Promise.allSettled([runOperationalPushJob(), runWhatsAppCollectionsJob(), runEfiPixJob()]);
    if (whatsapp.status === 'rejected') console.error('[whatsapp] Falha ao processar a fila.');
    if (pix.status === 'rejected') console.error('[efi-pix] Não foi possível concluir a consulta agendada.');
    if (push.status === 'rejected') throw push.reason;
    return Response.json({ ok: true, ...push.value, whatsapp: whatsapp.status === 'fulfilled' ? whatsapp.value : { skipped: 'error' },
      pix: pix.status === 'fulfilled' ? pix.value : { skipped: 'error' } });
  } catch (error) {
    console.error('[billing-push] Falha no processamento diário.');
    return Response.json({ error: error instanceof BillingPushError ? error.message : 'Falha no processamento diário.' },
      { status: error instanceof BillingPushError ? error.status : 500 });
  }
}
