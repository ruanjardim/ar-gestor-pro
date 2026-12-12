import { authErrorResponse, ensureSameOrigin, requireUser, writeAudit } from '@/lib/auth';
import { confirmAssistedBillingMessage, getWhatsappSummary, prepareClientBillingMessage } from '@/lib/whatsapp';
import { subscriptionErrorResponse, validSubscriptionId } from '@/lib/subscription-service';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const bodyText = (value: unknown) => typeof value === 'string' ? value : '';

function failure(error: unknown) {
  return authErrorResponse(error) ?? subscriptionErrorResponse(error) ?? json({ error: 'Não foi possível preparar a cobrança pelo WhatsApp.' }, 500);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const params = new URL(request.url).searchParams;
    if (params.get('action') === 'prepareClient') {
      return json(await prepareClientBillingMessage(user.organizationId, user.organizationName, validSubscriptionId(params.get('clientId'))));
    }
    return json(await getWhatsappSummary(user.organizationId));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    const body = await request.json() as Record<string, unknown> | null;
    if (body?.action !== 'confirmAssisted') {
      return json({ error: 'Use a Central de Cobranças para configurar ou solicitar um envio pela API oficial.' }, 410);
    }
    const clientId = validSubscriptionId(body.clientId);
    const confirmationId = bodyText(body.confirmationId);
    const phone = bodyText(body.phone);
    const message = bodyText(body.message).trim();
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(confirmationId)
      || !/^[1-9]\d{7,14}$/.test(phone) || !message || message.length > 5000) return json({ error: 'Confirmação de cobrança inválida.' }, 400);
    if (await confirmAssistedBillingMessage(user.organizationId, clientId, confirmationId, phone, message)) {
      await writeAudit(user, 'confirm_whatsapp_manual', 'client', clientId);
    }
    return json({ ok: true });
  } catch (error) { return failure(error); }
}
