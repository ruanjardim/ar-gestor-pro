import { randomBytes } from 'node:crypto';
import { and, count, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import { billingPushNotifications, billingPushPreferences, billingPushSubscriptions, users } from '@/db/schema';
import { defaultBillingPreferences, type BillingInbox, type BillingNotificationSettings } from '@/lib/billing-alerts';
import { billingVapidDetails, pushEndpointHash, pushErrorReason, pushErrorStatus, sendBillingPush, type DeviceSubscription } from '@/lib/billing-push-transport';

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

export async function markBillingRead(user: Owner, id?: number, db: Pick<Database, 'update'> = getDb()) {
  await db.update(billingPushNotifications).set({ readAt: new Date().toISOString() }).where(and(
    billingNoticeScope(user),
    isNull(billingPushNotifications.readAt), id === undefined ? undefined : eq(billingPushNotifications.id, id),
  ));
}

const deviceOwner = (user: Owner) => and(eq(billingPushSubscriptions.organizationId, user.organizationId), eq(billingPushSubscriptions.userId, user.id));
const deviceEndpoint = (user: Owner, endpoint: string) =>
  and(deviceOwner(user), eq(billingPushSubscriptions.endpointHash, pushEndpointHash(endpoint)));

function deviceScope(user: Owner, endpoint: string) {
  return and(deviceEndpoint(user, endpoint), isNull(billingPushSubscriptions.revokedAt));
}

const expiredStatus = (status: number | null) => status === 404 || status === 410;

export async function billingDeviceRegistered(user: Owner, endpoint: string) {
  const [device] = await getDb().select({
    id: billingPushSubscriptions.id, revokedAt: billingPushSubscriptions.revokedAt, status: billingPushSubscriptions.lastPushStatus,
  }).from(billingPushSubscriptions).where(deviceEndpoint(user, endpoint)).limit(1);
  const id = device && !device.revokedAt ? device.id : null;
  return { registered: id !== null, id, needsRenewal: Boolean(device?.revokedAt && expiredStatus(device.status)) };
}

export async function billingDeviceDiagnostics(user: Owner) {
  const devices = await getDb().select({
    id: billingPushSubscriptions.id, label: billingPushSubscriptions.deviceLabel,
    registeredAt: billingPushSubscriptions.registeredAt, lastContactAt: billingPushSubscriptions.lastContactAt,
    lastSyncedAt: billingPushSubscriptions.lastSyncedAt, lastPushAt: billingPushSubscriptions.lastPushAt,
    lastPushStatus: billingPushSubscriptions.lastPushStatus, lastPushReason: billingPushSubscriptions.lastPushReason,
  }).from(billingPushSubscriptions).where(and(deviceOwner(user), isNull(billingPushSubscriptions.revokedAt)))
    .orderBy(desc(billingPushSubscriptions.id));
  return { devices, vapidPublicKey: billingVapidDetails()?.publicKey ?? null };
}

export function describeBillingDevice(userAgent: string) {
  if (/iPad|Macintosh.+Mobile/.test(userAgent)) return 'iPad';
  if (/iPhone|iPod/.test(userAgent)) return 'iPhone';
  const system = /Android/.test(userAgent) ? 'Android' : /Windows/.test(userAgent) ? 'Windows' : /Macintosh/.test(userAgent) ? 'macOS' : '';
  const browser = /Edg(?:e|A|iOS)?\//.test(userAgent) ? 'Edge' : /(?:Chrome|CriOS)\//.test(userAgent) ? 'Chrome'
    : /(?:Firefox|FxiOS)\//.test(userAgent) ? 'Firefox' : /Safari\//.test(userAgent) ? 'Safari' : 'Navegador';
  return [browser, system].filter(Boolean).join(' · ');
}

export async function registerBillingDevice(user: Owner, subscription: DeviceSubscription, label: string) {
  if (!billingVapidDetails()) throw new BillingPushError('O envio de notificações está indisponível no servidor.', 503);
  const endpointHash = pushEndpointHash(subscription.endpoint);
  await getDb().transaction(async db => {
    await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, user.id), eq(users.organizationId, user.organizationId))).for('update');
    const owner = deviceOwner(user);
    const [active] = await db.select({ total: count() }).from(billingPushSubscriptions).where(and(owner, isNull(billingPushSubscriptions.revokedAt)));
    const [existing] = await db.select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions)
      .where(deviceScope(user, subscription.endpoint)).limit(1);
    if (!existing && active.total >= 10) throw new BillingPushError('Remova um dispositivo antes de inscrever outro.', 409);
    const at = new Date().toISOString();
    const values = { endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, authSecret: subscription.keys.auth, deviceLabel: label };
    await db.insert(billingPushSubscriptions).values({ organizationId: user.organizationId, userId: user.id, endpointHash, registeredAt: at, ...values })
      .onDuplicateKeyUpdate({ set: { endpointHash } });
    const [claimed] = await db.select({
      id: billingPushSubscriptions.id, registeredAt: billingPushSubscriptions.registeredAt,
      revokedAt: billingPushSubscriptions.revokedAt, status: billingPushSubscriptions.lastPushStatus,
    }).from(billingPushSubscriptions)
      .where(and(owner, eq(billingPushSubscriptions.endpointHash, endpointHash))).limit(1).for('update');
    if (!claimed) throw new BillingPushError('Remova a inscrição deste navegador e tente ativá-la novamente.', 409);
    if (claimed.revokedAt && expiredStatus(claimed.status)) throw new BillingPushError('A inscrição venceu. Recrie a inscrição no aparelho.', 409);
    await db.update(billingPushSubscriptions).set({ ...values, registeredAt: claimed.registeredAt ?? at, lastSyncedAt: at, revokedAt: null })
      .where(and(owner, eq(billingPushSubscriptions.id, claimed.id)));
    return claimed.id;
  });
}

export async function revokeBillingDevice(user: Owner, endpoint: string) {
  await getDb().update(billingPushSubscriptions).set({ revokedAt: new Date().toISOString() }).where(deviceScope(user, endpoint));
}

export async function revokeBillingDeviceById(user: Owner, id: number) {
  await getDb().update(billingPushSubscriptions).set({ revokedAt: new Date().toISOString() })
    .where(and(deviceOwner(user), eq(billingPushSubscriptions.id, id), isNull(billingPushSubscriptions.revokedAt)));
}

export async function renewBillingDevice(user: Owner, previousEndpoint: string, subscription: DeviceSubscription) {
  const endpointHash = pushEndpointHash(subscription.endpoint);
  const db = getDb();
  await db.transaction(async tx => {
    const scope = deviceScope(user, previousEndpoint);
    const [current] = await tx.select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions).where(scope).for('update');
    if (!current) throw new BillingPushError('Reative o Web Push neste aparelho.', 409);
    const [other] = await tx.select({ id: billingPushSubscriptions.id }).from(billingPushSubscriptions)
      .where(eq(billingPushSubscriptions.endpointHash, endpointHash)).limit(1);
    if (other && other.id !== current.id) throw new BillingPushError('A inscrição precisa ser atualizada no aparelho.', 409);
    await tx.update(billingPushSubscriptions).set({
      endpoint: subscription.endpoint, endpointHash, p256dh: subscription.keys.p256dh, authSecret: subscription.keys.auth,
      lastSyncedAt: new Date().toISOString(),
    }).where(scope);
  });
}

function toDeviceSubscription(row: { endpoint: string; p256dh: string; authSecret: string }): DeviceSubscription {
  return { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.authSecret } };
}

export async function testBillingDevice(user: Owner, target: string | number) {
  if (!billingVapidDetails()) throw new BillingPushError('O envio de notificações está indisponível no servidor.', 503);
  const db = getDb();
  const selection = typeof target === 'number'
    ? and(eq(billingPushSubscriptions.id, target), deviceOwner(user), isNull(billingPushSubscriptions.revokedAt))
    : deviceScope(user, target);
  const [device] = await db.select().from(billingPushSubscriptions).where(selection).limit(1);
  if (!device) throw new BillingPushError('Ative as notificações neste dispositivo antes de testar.', 409);
  const scope = and(selection, eq(billingPushSubscriptions.endpointHash, device.endpointHash));
  const [updated] = await db.update(billingPushSubscriptions).set({ lastTestAt: new Date().toISOString() }).where(and(scope,
    or(isNull(billingPushSubscriptions.lastTestAt), lt(billingPushSubscriptions.lastTestAt, new Date(Date.now() - 60_000).toISOString())),
  ));
  if (!updated.affectedRows) throw new BillingPushError('Aguarde um minuto para enviar outro teste.', 429);
  let status: number;
  try {
    const response = await sendBillingPush(toDeviceSubscription(device), {
      title: 'AR Gestor Pro — Teste de notificação',
      body: 'Notificação de teste do AR Gestor Pro.',
      tag: 'billing-7' + randomBytes(8).readBigUInt64BE().toString(),
    }, 300, 'high');
    status = response.statusCode;
  } catch (error) {
    const status = pushErrorStatus(error);
    const reason = pushErrorReason(error, device.endpoint);
    const at = new Date().toISOString();
    await db.update(billingPushSubscriptions).set({
      lastPushAt: at, lastPushStatus: status, lastPushReason: reason,
      ...(expiredStatus(status) ? { revokedAt: at } : {}),
    }).where(scope);
    const result = status ? ' (HTTP ' + status + (reason ? ' · ' + reason : '') + ')' : '';
    if (expiredStatus(status)) {
      throw new BillingPushError('A inscrição expirou' + result + '. Abra o AR Gestor Pro no aparelho e recrie a inscrição.', 409);
    }
    console.warn('[billing-push] Falha no envio de teste.', { deviceId: device.id, status, reason });
    if (status === 401 || status === 403) {
      throw new BillingPushError('O serviço recusou a inscrição deste aparelho' + result + '. Recrie a inscrição e envie outro teste.', 502);
    }
    throw new BillingPushError(status ? 'O serviço de notificações recusou o teste' + result + '.'
      : 'O servidor não conseguiu enviar o teste ao serviço de notificações. Tente novamente.', 502);
  }
  const at = new Date().toISOString();
  await db.update(billingPushSubscriptions).set({ lastContactAt: at, lastPushAt: at, lastPushStatus: status, lastPushReason: null }).where(scope);
  return { accepted: true, status };
}
