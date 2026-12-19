import { authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import { ensureOperationalNotificationSchema } from '@/db';
import { FinanceError } from '@/lib/finance-actions';
import { SubscriptionError } from '@/lib/subscription-planning';
import { dispatchOperationalNotifications } from '@/lib/operational-push-after';
import { previewSubscriptionReversal, reverseSubscriptionPayment } from '@/lib/subscription-reversal';
import {
  commitSubscription, previewSubscription, requireSubscriptionPermission, requireSubscriptionSchema,
  subscriptionDetails, subscriptionErrorResponse, validSubscriptionId,
} from '@/lib/subscription-service';

export const dynamic = 'force-dynamic';

const json = (payload: unknown, status = 200) => Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    requireSubscriptionPermission(user);
    const params = new URL(request.url).searchParams;
    const clientId = validSubscriptionId(params.get('clientId'));
    const beforeEvent = params.get('beforeEvent');
    const beforeReceipt = params.get('beforeReceipt');
    await requireSubscriptionSchema();
    return json(await subscriptionDetails(user.organizationId, clientId, 20,
      beforeEvent ? validSubscriptionId(beforeEvent) : undefined, beforeReceipt ? validSubscriptionId(beforeReceipt) : undefined));
  } catch (error) {
    const response = authErrorResponse(error) ?? subscriptionErrorResponse(error);
    if (response) return response;
    console.error('[subscriptions] Falha na leitura.');
    return json({ error: 'Não foi possível consultar a assinatura.' }, 500);
  }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    requireSubscriptionPermission(user);
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SubscriptionError('Dados da assinatura inválidos.');
    const values = body as Record<string, unknown>;
    const clientId = validSubscriptionId(values.clientId);
    if (values.stage !== 'preview' && values.stage !== 'commit') throw new SubscriptionError('Selecione a etapa da operação.');
    await requireSubscriptionSchema();
    if (values.action === 'reverse') {
      if (values.stage === 'preview') return json(await previewSubscriptionReversal(user, clientId,
        values.eventId == null ? undefined : validSubscriptionId(values.eventId)));
      if (!await ensureOperationalNotificationSchema()) throw new SubscriptionError('A correção está temporariamente indisponível. Tente novamente.', 503);
      const result = await reverseSubscriptionPayment(user, clientId, values);
      if (!result.repeated) dispatchOperationalNotifications(user.organizationId);
      return json(result);
    }
    if (values.stage === 'preview') return json(await previewSubscription(user, clientId, values));
    const result = await commitSubscription(user, clientId, values);
    if (!result.repeated) dispatchOperationalNotifications(user.organizationId);
    return json(result);
  } catch (error) {
    if (error instanceof FinanceError) return json({ error: error.message }, error.status);
    const response = authErrorResponse(error) ?? subscriptionErrorResponse(error);
    if (response) return response;
    console.error('[subscriptions] Falha na transação.');
    return json({ error: 'Não foi possível concluir a operação. Consulte o histórico antes de iniciar outra confirmação.' }, 500);
  }
}
