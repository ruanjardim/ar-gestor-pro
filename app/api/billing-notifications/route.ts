import { ensureBillingPushSchema } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import { billingAlertTypes, isBillingTime, type BillingPreferences } from '@/lib/billing-alerts';
import { BillingPushError, billingDeviceRegistered, getBillingInbox, getBillingNotificationSettings, markBillingRead, registerBillingDevice, revokeBillingDevice, saveBillingPreferences, testBillingDevice } from '@/lib/billing-push';
import { parseDeviceSubscription, parsePushEndpoint } from '@/lib/billing-push-transport';
import { readAppLicenseAlerts } from '@/lib/app-license-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function failure(error: unknown) {
  if (error instanceof BillingPushError) return json({ error: error.message }, error.status);
  return authErrorResponse(error) ?? json({ error: 'Não foi possível acessar a central de notificações.' }, 500);
}

async function ready() {
  if (!await ensureBillingPushSchema()) throw new BillingPushError('A central de notificações está indisponível.', 503);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    await ready();
    if (new URL(request.url).searchParams.get('view') === 'preferences') {
      return json(await getBillingNotificationSettings(user));
    }
    const [inbox, appLicenses] = await Promise.all([
      getBillingInbox(user), readAppLicenseAlerts(user.organizationId).catch(() => []),
    ]);
    return json({ ...inbox, appLicenses });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    const body: Record<string, unknown> | null = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Solicitação inválida.' }, 400);
    await ready();

    switch (body.action) {
      case 'preferences': {
        const input = body.preferences as Record<string, unknown> | undefined;
        if (!input || !isBillingTime(input.sendAt) || typeof input.enabled !== 'boolean'
          || billingAlertTypes.some(type => typeof input[type.key] !== 'boolean')
          || !billingAlertTypes.some(type => input[type.key] === true)) {
          return json({ error: 'Informe um horário válido e selecione pelo menos um tipo de alerta.' }, 400);
        }
        const preferences = { sendAt: input.sendAt, enabled: input.enabled, late: input.late, today: input.today, tomorrow: input.tomorrow } as BillingPreferences;
        await saveBillingPreferences(user, preferences);
        return json({ preferences });
      }
      case 'read': {
        const id = body.id;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return json({ error: 'Notificação inválida.' }, 400);
        await markBillingRead(user, id);
        return json({ ok: true });
      }
      case 'readAll':
        await markBillingRead(user);
        return json({ ok: true });
      case 'subscribe': {
        const subscription = parseDeviceSubscription(body.subscription);
        if (!subscription) return json({ error: 'Inscrição de notificação inválida ou incompatível.' }, 400);
        await registerBillingDevice(user, subscription);
        return json({ ok: true });
      }
      case 'unsubscribe':
      case 'device':
      case 'test': {
        const endpoint = parsePushEndpoint(body.endpoint);
        if (!endpoint) return json({ error: 'Dispositivo inválido.' }, 400);
        if (body.action === 'device') return json({ registered: await billingDeviceRegistered(user, endpoint) });
        if (body.action === 'test') await testBillingDevice(user, endpoint);
        else await revokeBillingDevice(user, endpoint);
        return json({ ok: true });
      }
      default:
        return json({ error: 'Ação inválida.' }, 400);
    }
  } catch (error) {
    return failure(error);
  }
}
