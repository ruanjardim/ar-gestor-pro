import { ensureOperationalNotificationSchema, ensureNotificationReadSchema } from '@/db';
import { authErrorResponse, ensureSameOrigin, requireUser } from '@/lib/auth';
import { getNotificationFeed, markSystemNotificationsRead } from '@/lib/notification-service';
import { notificationFilters, type NotificationFilter } from '@/lib/system-notifications';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const failure = (error: unknown) => authErrorResponse(error) ?? json({ error: 'Não foi possível acessar as notificações.' }, 500);

async function notificationFeedReady() {
  return (await Promise.all([ensureOperationalNotificationSchema(), ensureNotificationReadSchema()])).every(Boolean);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (!await notificationFeedReady()) return json({ error: 'A central de notificações está indisponível.' }, 503);
    const query = new URL(request.url).searchParams;
    const requestedPage = Number(query.get('page') ?? 1);
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) return json({ error: 'Página inválida.' }, 400);
    const view = query.get('view') ?? 'all';
    const feed = await getNotificationFeed(user, {
      requestedPage, filter: Object.hasOwn(notificationFilters, view) ? view as NotificationFilter : 'all', countOnly: view === 'count',
    });
    const version = query.get('v');
    if (version === '3') return json(feed);
    // An open tab from the prior release only knows the original icons and navigation targets.
    return json({ ...feed, items: feed.items.map(item => ({
      ...item, kind: item.kind === 'activity' || (version !== '2' && item.kind !== 'license') ? 'billing' : item.kind,
      destination: item.destination.page === 'dashboard' || (version !== '2' && item.destination.page === 'finance')
        ? { page: 'pending-billing' } : item.destination,
    })) });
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
      || !/^(?:billing|op):[1-9]\d{0,9}$/.test(key))) {
      return json({ error: 'Notificação inválida.' }, 400);
    }
    if (!await notificationFeedReady()) return json({ error: 'A central de notificações está indisponível.' }, 503);
    await markSystemNotificationsRead(user, readAll ? undefined : key);
    return json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
