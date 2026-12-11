import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { notificationReads } from '@/db/schema';
import { appLicenseAlertDays, type AppLicenseAlert } from '@/lib/app-license';
import { readAppLicenseAlerts } from '@/lib/app-license-service';
import type { SessionUser } from '@/lib/auth';
import { billingAlertText, type BillingNotice } from '@/lib/billing-alerts';
import { countBillingNotices, listBillingNotices, markBillingRead } from '@/lib/billing-push';
import { addDaysToDateKey, saoPauloTimeZone } from '@/lib/business-date';
import type { NotificationFeed, SystemNotification } from '@/lib/system-notifications';

type Owner = Pick<SessionUser, 'id' | 'organizationId'>;

const pageSize = 25;
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const date = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', dateStyle: 'short' });
const utcOffset = new Intl.DateTimeFormat('en', { timeZone: saoPauloTimeZone, timeZoneName: 'longOffset' });
const licenseKey = (license: AppLicenseAlert) => `license:${license.id}:${license.expiresOn}`;

function billingNotification(notice: BillingNotice): SystemNotification {
  return {
    key: `billing:${notice.id}`,
    kind: 'billing',
    tone: notice.late ? 'danger' : 'warning',
    title: billingAlertText(notice),
    description: notice.late ? `Em atraso ${currency.format(notice.overdueCents / 100)}` : '',
    createdAt: notice.createdAt,
    readAt: notice.readAt,
    destination: { page: 'pending-billing' },
  };
}

function licenseNotification(license: AppLicenseAlert, readAt: string | null): SystemNotification {
  const warningStartsOn = addDaysToDateKey(license.expiresOn, -appLicenseAlertDays);
  const startsOn = license.activatedOn > warningStartsOn ? license.activatedOn : warningStartsOn;
  const offset = utcOffset.formatToParts(new Date(`${startsOn}T12:00:00Z`))
    .find(part => part.type === 'timeZoneName')?.value.slice(3) || '+00:00';
  const startsAt = new Date(`${startsOn}T00:00:00${offset}`).toISOString();
  const due = date.format(new Date(`${license.expiresOn}T12:00:00Z`));
  const details = [license.app, license.clientName, license.device, `Vencimento em ${due}`].filter(Boolean);
  return {
    key: licenseKey(license),
    kind: 'license',
    tone: license.expired ? 'danger' : 'info',
    title: license.expired ? 'Licença de aplicativo vencida' : 'Licença de aplicativo a vencer',
    description: details.join(' · '),
    // Esses avisos aparecem quando a licença entra na janela de vencimento.
    createdAt: license.createdAt > startsAt ? license.createdAt : startsAt,
    readAt,
    destination: { page: 'client', clientId: license.clientId },
  };
}

async function listLicenseNotifications(user: Owner) {
  const licenses = await readAppLicenseAlerts(user.organizationId);
  if (!licenses.length) return [];
  const reads = await getDb().select({
    key: notificationReads.notificationKey, readAt: notificationReads.readAt,
  }).from(notificationReads).where(and(
    eq(notificationReads.organizationId, user.organizationId), eq(notificationReads.userId, user.id),
    inArray(notificationReads.notificationKey, licenses.map(licenseKey)),
  ));
  const readByKey = new Map(reads.map(read => [read.key, read.readAt]));
  return licenses.map(license => licenseNotification(license, readByKey.get(licenseKey(license)) ?? null));
}

export async function getNotificationFeed(user: Owner, options: {
  requestedPage: number; unreadOnly: boolean; countOnly: boolean;
}): Promise<NotificationFeed> {
  const [billingCounts, licenses] = await Promise.all([countBillingNotices(user), listLicenseNotifications(user)]);
  const unreadLicenses = licenses.filter(license => !license.readAt);
  const unread = billingCounts.unread + unreadLicenses.length;
  if (options.countOnly) return { items: [], unread, page: 1, pages: 1 };

  const matchingLicenses = options.unreadOnly ? unreadLicenses : licenses;
  const matchingBilling = options.unreadOnly ? billingCounts.unread : billingCounts.total;
  const pages = Math.max(1, Math.ceil((matchingLicenses.length + matchingBilling) / pageSize));
  const page = Math.min(options.requestedPage, pages);
  const billing = matchingBilling ? await listBillingNotices(user, page * pageSize, options.unreadOnly) : [];
  const items = [...billing.map(billingNotification), ...matchingLicenses]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice((page - 1) * pageSize, page * pageSize);
  return { items, unread, page, pages };
}

export async function markSystemNotificationsRead(user: Owner, key?: string) {
  if (key?.startsWith('billing:')) {
    await markBillingRead(user, Number(key.slice('billing:'.length)));
    return;
  }
  const licenses = await readAppLicenseAlerts(user.organizationId);
  const keys = licenses.map(licenseKey).filter(candidate => key === undefined || key === candidate);
  const readAt = new Date().toISOString();
  await getDb().transaction(async db => {
    if (keys.length) {
      await db.insert(notificationReads).values(keys.map(notificationKey => ({
        organizationId: user.organizationId, userId: user.id, notificationKey, readAt,
      }))).onDuplicateKeyUpdate({ set: { readAt: sql`read_at` } });
    }
    if (key === undefined) await markBillingRead(user, undefined, db);
  });
}
