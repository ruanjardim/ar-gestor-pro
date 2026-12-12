import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { notificationReads as reads, operationalNotifications as events } from '@/db/schema';
import type { SessionUser } from '@/lib/auth';
import { billingAlertText, type BillingNotice } from '@/lib/billing-alerts';
import { countBillingNotices, listBillingNotices, markBillingRead } from '@/lib/billing-push';
import { sharedNotificationAudiences } from '@/lib/notification-audience';
import { noticeMoney } from '@/lib/operational-notification-rules';
import { parseNotificationPath, type NotificationFeed, type NotificationFilter, type SystemNotification } from '@/lib/system-notifications';

type Owner = Pick<SessionUser, 'id' | 'organizationId' | 'role' | 'financeAccess' | 'platformAdmin'>;
const pageSize = 25;
const columns = {
  id: events.id, kind: events.kind, tone: events.tone, title: events.title, description: events.description,
  createdAt: events.createdAt, destination: events.destination, readAt: reads.readAt,
};
const eventScope = (user: Owner) => and(eq(events.organizationId, user.organizationId), or(
  inArray(events.audience, sharedNotificationAudiences(user)),
  and(eq(events.audience, 'personal'), eq(events.recipientUserId, user.id)),
));
const joinRead = (user: Owner) => and(eq(reads.organizationId, user.organizationId), eq(reads.userId, user.id),
  eq(reads.notificationKey, sql`CONCAT('op:', ${events.id})`));

function legacyNotice(notice: BillingNotice): SystemNotification {
  return {
    key: 'billing:' + notice.id, kind: 'billing', tone: notice.late ? 'danger' : 'warning',
    title: billingAlertText(notice), description: notice.late ? 'Em atraso ' + noticeMoney(notice.overdueCents) : '',
    createdAt: notice.createdAt, readAt: notice.readAt, destination: { page: 'pending-billing' },
  };
}

function filterEvents(filter: NotificationFilter) {
  if (filter === 'unread') return isNull(reads.readAt);
  if (filter === 'upcoming') return and(inArray(events.kind, ['receivable', 'payable']), inArray(events.tone, ['warning', 'income', 'expense']));
  if (filter === 'overdue') return eq(events.tone, 'danger');
  if (filter === 'license') return eq(events.license, true);
  if (filter !== 'all') return eq(events.kind, filter);
}

export async function getNotificationFeed(user: Owner, options: {
  requestedPage: number; filter: NotificationFilter; countOnly: boolean;
}): Promise<NotificationFeed> {
  const filter = options.filter;
  const db = getDb();
  const [legacy, [counts]] = await Promise.all([
    countBillingNotices(user),
    db.select({
      unread: sql<number>`COALESCE(SUM(${reads.readAt} IS NULL),0)`.mapWith(Number),
      total: count(),
    }).from(events).leftJoin(reads, joinRead(user)).where(eventScope(user)),
  ]);
  const unread = legacy.unread + counts.unread;
  if (options.countOnly) return { items: [], unread, page: 1, pages: 1 };
  const keepLegacy = filter === 'all' || filter === 'unread';
  const legacyTotal = filter === 'all' ? legacy.total : filter === 'unread' ? legacy.unread : 0;
  const globalTotal = filter === 'all' ? counts.total : filter === 'unread' ? counts.unread
    : (await db.select({ total: count() }).from(events).where(and(eventScope(user), filterEvents(filter))))[0].total;
  const pages = Math.max(1, Math.ceil((legacyTotal + globalTotal) / pageSize));
  const page = Math.min(options.requestedPage, pages);
  const limit = keepLegacy && legacyTotal ? page * pageSize : pageSize;
  const offset = keepLegacy && legacyTotal ? 0 : (page - 1) * pageSize;
  const [operational, previous] = await Promise.all([
    db.select(columns).from(events).leftJoin(reads, joinRead(user))
      .where(and(eventScope(user), filterEvents(filter))).orderBy(desc(events.createdAt), desc(events.id)).limit(limit).offset(offset),
    keepLegacy && legacyTotal ? listBillingNotices(user, limit, filter === 'unread') : [],
  ]);
  const global = operational.map((row): SystemNotification => ({
    key: 'op:' + row.id, kind: row.kind as SystemNotification['kind'], tone: row.tone as SystemNotification['tone'],
    title: row.title, description: row.description, createdAt: row.createdAt, readAt: row.readAt,
    destination: parseNotificationPath(row.destination) ?? { page: 'pending-billing' },
  }));
  const items = previous.length ? [...global, ...previous.map(legacyNotice)]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice((page - 1) * pageSize, page * pageSize) : global;
  return { items, unread, page, pages };
}

export async function markSystemNotificationsRead(user: Owner, key?: string) {
  if (key?.startsWith('billing:')) {
    await markBillingRead(user, Number(key.slice('billing:'.length)));
    return;
  }
  const id = key?.startsWith('op:') ? Number(key.slice(3)) : null;
  if (key && !id) return;
  const at = new Date().toISOString();
  await getDb().transaction(async db => {
    await db.execute(sql`
      INSERT INTO notification_reads (organization_id, user_id, notification_key, read_at)
      SELECT ${user.organizationId}, ${user.id}, CONCAT('op:', id), ${at}
      FROM operational_notifications
      WHERE ${eventScope(user)} ${id ? sql`AND id = ${id}` : sql.empty()}
      ON DUPLICATE KEY UPDATE read_at = notification_reads.read_at
    `);
    if (!key) await markBillingRead(user, undefined, db);
  });
}
