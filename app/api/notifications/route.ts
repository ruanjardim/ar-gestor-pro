import { ensureBillingPushSchema, ensureNotificationReadSchema } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import { getNotificationFeed, markSystemNotificationsRead } from '@/lib/notification-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const failure = (error: unknown) => authErrorResponse(error) ?? json({ error: 'Não foi possível acessar as notificações.' }, 500);

async function notificationFeedReady() {
  return (await Promise.all([ensureBillingPushSchema(), ensureNotificationReadSchema()])).every(Boolean);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (!await notificationFeedReady()) return json({ error: 'A central de notificações está indisponível.' }, 503);
    const query = new URL(request.url).searchParams;
    const requestedPage = Number(query.get('page') ?? 1);
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) return json({ error: 'Página inválida.' }, 400);
    return json(await getNotificationFeed(user, {
      requestedPage, unreadOnly: query.get('view') === 'unread', countOnly: query.get('view') === 'count',
    }));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    ensureSameOrigin(request);
    const user = await requireUser(request);
    const body = await request.json().catch(() => null);
    const key = body?.key;
    const readAll = body?.action === 'readAll';
    if (!readAll && (body?.action !== 'read' || typeof key !== 'string'
      || !/^(billing:[1-9]\d{0,9}|license:[1-9]\d{0,9}:\d{4}-\d{2}-\d{2})$/.test(key))) {
      return json({ error: 'Notificação inválida.' }, 400);
    }
    if (!await notificationFeedReady()) return json({ error: 'A central de notificações está indisponível.' }, 503);
    await markSystemNotificationsRead(user, readAll ? undefined : key);
    return json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
