import { and, count, desc, eq, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { ensureBillingPushSchema, ensureSubscriptionBillingSchema, getDb, withBillingPushJobLock, type Database } from '@/db';
import { billingPushDeliveries, billingPushNotifications, billingPushPreferences, billingPushSubscriptions, clients, organizations, users } from '@/db/schema';
import { billingAlertText, billingAlertTitle, billingLocalTime, defaultBillingPreferences, selectBillingAlerts, summarizeBillingAlerts, type BillingInbox, type BillingNotificationSettings, type BillingPreferences, type BillingSummary } from '@/lib/billing-alerts';
import { billingVapidDetails, pushEndpointHash, pushErrorStatus, sendBillingPush, type DeviceSubscription } from '@/lib/billing-push-transport';
import { addDaysToDateKey, saoPauloDateKey } from '@/lib/business-date';
import { chargeAllowed, cycleCharge } from '@/lib/subscription-billing';
import { loadOrganizationBilling } from '@/lib/subscription-service';

type Owner = { id: number; organizationId: number };

export class BillingPushError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const preferenceColumns = {
  enabled: billingPushPreferences.enabled, sendAt: billingPushPreferences.sendAt,
  late: billingPushPreferences.late, today: billingPushPreferences.today, tomorrow: billingPushPreferences.tomorrow,
};
const noticeColumns = {
  id: billingPushNotifications.id, createdAt: billingPushNotifications.createdAt, readAt: billingPushNotifications.readAt,
  late: billingPushNotifications.late, today: billingPushNotifications.today, tomorrow: billingPushNotifications.tomorrow,
  overdueCents: billingPushNotifications.overdueCents,
};

const billingNoticeScope = (user: Owner) => and(
  eq(billingPushNotifications.organizationId, user.organizationId), eq(billingPushNotifications.userId, user.id),
);

export async function getBillingNotificationSettings(user: Owner): Promise<BillingNotificationSettings> {
  const [preferences] = await getDb().select(preferenceColumns).from(billingPushPreferences)
    .where(and(eq(billingPushPreferences.organizationId, user.organizationId), eq(billingPushPreferences.userId, user.id))).limit(1);
  return { preferences: preferences ?? defaultBillingPreferences, vapidPublicKey: billingVapidDetails()?.publicKey ?? null };
}

export async function countBillingNotices(user: Owner) {
  const [counts] = await getDb().select({
    total: count(),
    unread: sql<number>`COALESCE(SUM(${billingPushNotifications.readAt} IS NULL), 0)`.mapWith(Number),
  }).from(billingPushNotifications).where(billingNoticeScope(user));
  return counts;
}

export function listBillingNotices(user: Owner, limit: number, unreadOnly = false) {
  return getDb().select(noticeColumns).from(billingPushNotifications)
    .where(and(billingNoticeScope(user), unreadOnly ? isNull(billingPushNotifications.readAt) : undefined))
    .orderBy(desc(billingPushNotifications.createdAt), desc(billingPushNotifications.id)).limit(limit);
}

export async function getBillingInbox(user: Owner): Promise<BillingInbox> {
  const [settings, notifications, counts] = await Promise.all([
    getBillingNotificationSettings(user), listBillingNotices(user, 50), countBillingNotices(user),
  ]);
  return { ...settings, notifications, unread: counts.unread };
}

export async function saveBillingPreferences(user: Owner, preferences: BillingPreferences) {
  await getDb().insert(billingPushPreferences).values({ organizationId: user.organizationId, userId: user.id, ...preferences })
    .onDuplicateKeyUpdate({ set: preferences });
}

export async function markBillingRead(user: Owner, id?: number, db: Pick<Database, 'update'> = getDb()) {
  await db.update(billingPushNotifications).set({ readAt: new Date().toISOString() }).where(and(
    billingNoticeScope(user),
    isNull(billingPushNotifications.readAt), id === undefined ? undefined : eq(billingPushNotifications.id, id),
  ));
}

function deviceScope(user: Owner, endpoint: string) {
  return and(eq(billingPushSubscriptions.organizationId, user.organizationId), eq(billingPushSubscriptions.userId, user.id),
    eq(billingPushSubscriptions.endpointHash, pushEndpointHash(endpoint)), isNull(billingPushSubscriptions.revokedAt));
}

export async function billingDeviceRegistered(user: Owner, endpoint: string) {
  const [device] = await getDb().select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions).where(deviceScope(user, endpoint)).limit(1);
  return Boolean(device);
}

export async function registerBillingDevice(user: Owner, subscription: DeviceSubscription) {
  if (!billingVapidDetails()) throw new BillingPushError('O envio de notificações está indisponível no servidor.', 503);
  const endpointHash = pushEndpointHash(subscription.endpoint);
  await getDb().transaction(async db => {
    await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, user.id), eq(users.organizationId, user.organizationId))).for('update');
    const owner = and(eq(billingPushSubscriptions.organizationId, user.organizationId), eq(billingPushSubscriptions.userId, user.id));
    const [active] = await db.select({ total: count() }).from(billingPushSubscriptions).where(and(owner, isNull(billingPushSubscriptions.revokedAt)));
    const [existing] = await db.select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions)
      .where(deviceScope(user, subscription.endpoint)).limit(1);
    if (!existing && active.total >= 10) throw new BillingPushError('Remova um dispositivo antes de inscrever outro.', 409);
    const values = { endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, authSecret: subscription.keys.auth };
    await db.insert(billingPushSubscriptions).values({ organizationId: user.organizationId, userId: user.id, endpointHash, ...values })
      .onDuplicateKeyUpdate({ set: { endpointHash } });
    const [claimed] = await db.select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions)
      .where(and(owner, eq(billingPushSubscriptions.endpointHash, endpointHash))).limit(1).for('update');
    if (!claimed) throw new BillingPushError('Remova a inscrição deste navegador e tente ativá-la novamente.', 409);
    await db.update(billingPushSubscriptions).set({ ...values, revokedAt: null }).where(and(owner, eq(billingPushSubscriptions.id, claimed.id)));
    await db.insert(billingPushPreferences).values({ organizationId: user.organizationId, userId: user.id, enabled: true })
      .onDuplicateKeyUpdate({ set: { enabled: true } });
  });
}

export async function revokeBillingDevice(user: Owner, endpoint: string) {
  await getDb().update(billingPushSubscriptions).set({ revokedAt: new Date().toISOString() }).where(deviceScope(user, endpoint));
}

function toDeviceSubscription(row: { endpoint: string; p256dh: string; authSecret: string }): DeviceSubscription {
  return { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.authSecret } };
}

export async function testBillingDevice(user: Owner, endpoint: string) {
  if (!billingVapidDetails()) throw new BillingPushError('O envio de notificações está indisponível no servidor.', 503);
  const db = getDb();
  const scope = deviceScope(user, endpoint);
  const [device] = await db.select().from(billingPushSubscriptions).where(scope).limit(1);
  if (!device) throw new BillingPushError('Ative as notificações neste dispositivo antes de testar.', 409);
  const [updated] = await db.update(billingPushSubscriptions).set({ lastTestAt: new Date().toISOString() }).where(and(scope,
    or(isNull(billingPushSubscriptions.lastTestAt), lt(billingPushSubscriptions.lastTestAt, new Date(Date.now() - 60_000).toISOString())),
  ));
  if (!updated.affectedRows) throw new BillingPushError('Aguarde um minuto para enviar outro teste.', 429);
  try {
    await sendBillingPush(toDeviceSubscription(device), {
      title: 'AR Gestor Pro — Teste de notificações',
      body: 'Este dispositivo pode receber os alertas de cobrança do AR Gestor Pro.',
      tag: 'billing-push-test',
    }, 60);
  } catch (error) {
    const status = pushErrorStatus(error);
    if (status === 404 || status === 410) {
      await revokeBillingDevice(user, endpoint);
      throw new BillingPushError('A inscrição expirou. Remova e reative as notificações neste aparelho.', 409);
    }
    console.warn('[billing-push] Falha no envio de teste.', { status });
    throw new BillingPushError('O serviço de notificações não aceitou o teste. Tente novamente.', 502);
  }
}

async function summarizeOrganization(db: Database, organizationId: number, today: string) {
  const [rows, billing] = await Promise.all([
    db.select({ id: clients.id, dueDate: clients.dueDate, amount: clients.amount, billingStatus: clients.billingStatus, billingEndsAt: clients.billingEndsAt })
      .from(clients).where(and(eq(clients.organizationId, organizationId), lte(clients.dueDate, addDaysToDateKey(today, 1)))),
    loadOrganizationBilling(organizationId, today, db),
  ]);
  return summarizeBillingAlerts(rows.map(client => ({
    dueDate: client.dueDate, amount: cycleCharge(client.amount, billing.settings.get(client.id)),
    eligible: chargeAllowed(client, billing.periods.get(client.id) ?? [], today),
  })), today);
}

export async function runBillingPushJob(now = new Date()) {
  if (!billingVapidDetails()) throw new BillingPushError('Credencial Web Push indisponível.', 503);
  if (!await ensureBillingPushSchema() || !await ensureSubscriptionBillingSchema()) {
    throw new BillingPushError('As tabelas de cobrança não estão disponíveis.', 503);
  }
  const day = saoPauloDateKey(now);
  const time = billingLocalTime(now);
  const iso = now.toISOString();
  const result = await withBillingPushJobLock(async db => {
    const totals = { created: 0, sent: 0, retrying: 0, failed: 0, expired: 0 };
    const cache = new Map<number, Promise<BillingSummary>>();
    const summaryFor = (id: number) => {
      if (!cache.has(id)) cache.set(id, summarizeOrganization(db, id, day));
      return cache.get(id)!;
    };
    const candidates = await db.select({ id: billingPushPreferences.id, organizationId: billingPushPreferences.organizationId,
      userId: billingPushPreferences.userId, ...preferenceColumns }).from(billingPushPreferences)
      .innerJoin(users, and(eq(users.id, billingPushPreferences.userId), eq(users.organizationId, billingPushPreferences.organizationId)))
      .innerJoin(organizations, eq(organizations.id, billingPushPreferences.organizationId))
      .where(and(eq(users.status, 'active'), eq(organizations.status, 'active'), eq(billingPushPreferences.enabled, true),
        lte(billingPushPreferences.sendAt, time), or(isNull(billingPushPreferences.lastEvaluatedOn), lt(billingPushPreferences.lastEvaluatedOn, day)),
        sql`EXISTS (SELECT 1 FROM ${billingPushSubscriptions} s WHERE s.organization_id = ${billingPushPreferences.organizationId} AND s.user_id = ${billingPushPreferences.userId} AND s.revoked_at IS NULL)`))
      .orderBy(billingPushPreferences.id).limit(100);

    for (const user of candidates) {
      try {
        const summary = selectBillingAlerts(await summaryFor(user.organizationId), user);
        await db.transaction(async tx => {
          if (billingAlertText(summary)) {
            const devices = await tx.select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions)
              .where(and(eq(billingPushSubscriptions.organizationId, user.organizationId), eq(billingPushSubscriptions.userId, user.userId), isNull(billingPushSubscriptions.revokedAt)));
            if (devices.length) {
              const [notification] = await tx.insert(billingPushNotifications).values({
                organizationId: user.organizationId, userId: user.userId, billingDay: day, createdAt: iso, ...summary,
              }).$returningId();
              await tx.insert(billingPushDeliveries).values(devices.map(device => ({ notificationId: notification.id,
                subscriptionId: device.id, billingDay: day, nextAttemptAt: iso })));
              totals.created += 1;
            }
          }
          await tx.update(billingPushPreferences).set({ lastEvaluatedOn: day }).where(eq(billingPushPreferences.id, user.id));
        });
      } catch {
        totals.failed += 1;
        console.warn('[billing-push] Não foi possível preparar o alerta diário.', { preferenceId: user.id });
      }
    }

    await db.update(billingPushDeliveries).set({ state: 'expired' }).where(and(eq(billingPushDeliveries.state, 'pending'), lt(billingPushDeliveries.billingDay, day)));
    const queue = await db.select({ id: billingPushDeliveries.id, attempts: billingPushDeliveries.attempts,
      notificationId: billingPushNotifications.id, organizationId: billingPushNotifications.organizationId,
      device: billingPushSubscriptions, preferences: { ...preferenceColumns } }).from(billingPushDeliveries)
      .innerJoin(billingPushNotifications, eq(billingPushNotifications.id, billingPushDeliveries.notificationId))
      .innerJoin(billingPushSubscriptions, and(eq(billingPushSubscriptions.id, billingPushDeliveries.subscriptionId),
        eq(billingPushSubscriptions.organizationId, billingPushNotifications.organizationId), eq(billingPushSubscriptions.userId, billingPushNotifications.userId)))
      .innerJoin(billingPushPreferences, and(eq(billingPushPreferences.organizationId, billingPushNotifications.organizationId), eq(billingPushPreferences.userId, billingPushNotifications.userId)))
      .innerJoin(users, and(eq(users.id, billingPushNotifications.userId), eq(users.organizationId, billingPushNotifications.organizationId)))
      .innerJoin(organizations, eq(organizations.id, billingPushNotifications.organizationId))
      .where(and(eq(billingPushDeliveries.state, 'pending'), eq(billingPushDeliveries.billingDay, day), lte(billingPushDeliveries.nextAttemptAt, iso),
        isNull(billingPushSubscriptions.revokedAt), eq(billingPushPreferences.enabled, true), eq(users.status, 'active'), eq(organizations.status, 'active')))
      .orderBy(billingPushDeliveries.nextAttemptAt, billingPushDeliveries.id).limit(24);

    for (let index = 0; index < queue.length; index += 6) {
      await Promise.all(queue.slice(index, index + 6).map(async task => {
        const filter = eq(billingPushDeliveries.id, task.id);
        const attempts = task.attempts + 1;
        const retryAt = new Date(now.getTime() + (attempts === 1 ? 5 : 15) * 60_000).toISOString();
        let message: string;
        try {
          message = billingAlertText(selectBillingAlerts(await summaryFor(task.organizationId), task.preferences));
        } catch {
          totals.failed += 1;
          return;
        }
        if (!message) {
          await db.update(billingPushDeliveries).set({ state: 'skipped' }).where(filter);
          return;
        }
        await db.update(billingPushDeliveries).set({ attempts, nextAttemptAt: retryAt, state: attempts >= 3 ? 'failed' : 'pending' }).where(filter);
        try {
          await sendBillingPush(toDeviceSubscription(task.device), { title: billingAlertTitle, body: `${message}. Toque para gerenciar suas cobranças.`, tag: `billing-${task.notificationId}` });
          await db.update(billingPushDeliveries).set({ state: 'sent' }).where(filter);
          totals.sent += 1;
        } catch (error) {
          const status = pushErrorStatus(error);
          if (status === 404 || status === 410) {
            await db.update(billingPushSubscriptions).set({ revokedAt: iso }).where(eq(billingPushSubscriptions.id, task.device.id));
            await db.update(billingPushDeliveries).set({ state: 'expired' }).where(filter);
            totals.expired += 1;
          } else if (attempts < 3 && (!status || status === 429 || status >= 500)) {
            totals.retrying += 1;
          } else {
            await db.update(billingPushDeliveries).set({ state: 'failed' }).where(filter);
            console.warn('[billing-push] Entrega rejeitada.', { deliveryId: task.id, status, attempts });
            totals.failed += 1;
          }
        }
      }));
    }
    return totals;
  });
  if (result && (result.sent || result.expired || result.retrying || result.failed)) console.info('[billing-push] Lote processado.', result);
  return result ?? { skipped: 'running' };
}
