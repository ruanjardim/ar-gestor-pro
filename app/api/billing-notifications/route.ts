import { ensureOperationalNotificationSchema } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import { BillingPushError, billingDeviceDiagnostics, billingDeviceRegistered, describeBillingDevice, getBillingInbox, getBillingNotificationSettings, markBillingRead, registerBillingDevice, renewBillingDevice, revokeBillingDevice, revokeBillingDeviceById, testBillingDevice } from '@/lib/billing-push';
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
  if (!await ensureOperationalNotificationSchema()) throw new BillingPushError('A central de notificações está indisponível.', 503);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    await ready();
    const view = new URL(request.url).searchParams.get('view');
    if (view === 'devices') return json(await billingDeviceDiagnostics(user));
    if (view === 'preferences') {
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
    if (Number(request.headers.get('content-length')) > 16_384) return json({ error: 'Solicitação de notificação muito grande.' }, 413);
    const body: Record<string, unknown> | null = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Solicitação inválida.' }, 400);
    await ready();

    switch (body.action) {
      case 'preferences':
        return json({ error: 'Os alertas operacionais usam o horário global de Brasília.' }, 409);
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
        await registerBillingDevice(user, subscription, describeBillingDevice(request.headers.get('user-agent') ?? ''));
        return json({ ok: true });
      }
      case 'renew': {
        const previous = parsePushEndpoint(body.previousEndpoint);
        const subscription = parseDeviceSubscription(body.subscription);
        if (!previous || !subscription) return json({ error: 'Inscrição de notificação inválida ou incompatível.' }, 400);
        await renewBillingDevice(user, previous, subscription);
        return json({ ok: true });
      }
      case 'removeDevice': {
        const id = body.id;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) return json({ error: 'Dispositivo inválido.' }, 400);
        await revokeBillingDeviceById(user, id);
        return json({ ok: true });
      }
      case 'testDevice': {
        const id = body.id;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) return json({ error: 'Dispositivo inválido.' }, 400);
        return json(await testBillingDevice(user, id));
      }
      case 'unsubscribe':
      case 'device':
      case 'test': {
        const endpoint = parsePushEndpoint(body.endpoint);
        if (!endpoint) return json({ error: 'Dispositivo inválido.' }, 400);
        if (body.action === 'device') return json(await billingDeviceRegistered(user, endpoint));
        if (body.action === 'test') return json(await testBillingDevice(user, endpoint));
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
