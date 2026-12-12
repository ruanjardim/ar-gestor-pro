import { createECDH, createHash, ECDH, hkdfSync, timingSafeEqual } from 'node:crypto';
import webPush from 'web-push';
import { notificationPath, parseNotificationPath } from './system-notifications.ts';

const appOrigin = 'https://argestorpro.com.br';
const publicPushHosts = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const applePushReasons = new Set([
  'BadTtl', 'BadUrgency', 'BadWebPushRequest', 'BadWebPushTopic', 'VapidPkHashMismatch',
  'BadAuthorizationHeader', 'BadJwtToken', 'BadVapidPublicKey', 'BadPath', 'MethodNotAllowed',
  'PayloadTooLarge', 'TooManyRequests', 'IdleTimeout', 'InternalServerError', 'ServiceUnavailable', 'Shutdown',
]);
const isApplePushHost = (hostname: string) => hostname.endsWith('.push.apple.com');

export type DeviceSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type PushPayload = { title: string; body: string; tag: string; href?: string; timestamp?: number };

export function parsePushEndpoint(input: unknown) {
  if (typeof input !== 'string' || !input.length || input.length > 4096) return null;
  try {
    const url = new URL(input);
    const accepted = publicPushHosts.has(url.hostname) || isApplePushHost(url.hostname)
      || url.hostname.endsWith('.notify.windows.com');
    return accepted && url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash ? url.href : null;
  } catch {
    return null;
  }
}

export function pushEndpointHash(endpoint: string) {
  return createHash('sha256').update(endpoint).digest('hex');
}

function decodeKey(value: unknown, size: number) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length !== Math.ceil(size * 4 / 3)) return null;
  const raw = Buffer.from(value, 'base64url');
  return raw.length === size && raw.toString('base64url') === value ? raw : null;
}

export function parseDeviceSubscription(input: unknown): DeviceSubscription | null {
  if (!input || typeof input !== 'object') return null;
  const data = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = parsePushEndpoint(data.endpoint);
  const p256dh = decodeKey(data.keys?.p256dh, 65);
  const auth = decodeKey(data.keys?.auth, 16);
  if (!endpoint || !p256dh || p256dh[0] !== 4 || !auth) return null;
  try { ECDH.convertKey(p256dh, 'prime256v1'); } catch { return null; }
  return { endpoint, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } };
}

export function billingVapidDetails() {
  const configured = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  const credentialsKey = process.env.CREDENTIALS_KEY;
  const seed = configured ? decodeKey(configured, 32) : credentialsKey && credentialsKey.length >= 32
    ? Buffer.from(hkdfSync('sha256', credentialsKey, 'AR Gestor Pro', 'billing-web-push-vapid:v1', 32)) : null;
  if (!seed) return null;
  const key = createECDH('prime256v1');
  try {
    key.setPrivateKey(seed);
  } catch {
    return null;
  }
  return {
    subject: appOrigin,
    publicKey: key.getPublicKey().toString('base64url'),
    privateKey: seed.toString('base64url'),
  };
}

export function validBillingCronSecret(received: string | null) {
  const expected = process.env.AUTOMATION_SECRET;
  if (!expected || !received) return false;
  const provided = Buffer.from(received);
  const configured = Buffer.from(expected);
  return provided.length === configured.length && timingSafeEqual(provided, configured);
}

export function serializeBillingPush(payload: PushPayload) {
  const destination = payload.href ? parseNotificationPath(payload.href) : null;
  const href = destination ? notificationPath(destination) : '/dashboard';
  const message = {
    ...payload, href, body: '', web_push: 8030,
    notification: {
      title: payload.title, body: '', tag: payload.tag, lang: 'pt-BR', silent: false,
      icon: new URL('/pwa/core-192.png?v=3', appOrigin).href,
      navigate: new URL(href, appOrigin).href,
    },
  };
  // The current worker and installed older workers both support the flat fields.
  // The duplicated body must still fit within the Web Push payload limit.
  let budget = Math.floor((3800 - Buffer.byteLength(JSON.stringify(message))) / 2);
  let body = '';
  for (const character of payload.body) {
    budget -= Buffer.byteLength(JSON.stringify(character)) - 2;
    if (budget < 0) break;
    body += character;
  }
  message.body = body;
  message.notification.body = body;
  return JSON.stringify(message);
}

export function sendBillingPush(subscription: DeviceSubscription, payload: PushPayload, ttl = 600, urgency: 'normal' | 'high' = 'normal') {
  const vapidDetails = billingVapidDetails();
  if (!vapidDetails || !parseDeviceSubscription(subscription)) throw new Error('Web Push indisponível.');
  const apple = isApplePushHost(new URL(subscription.endpoint).hostname);
  return webPush.sendNotification(subscription, serializeBillingPush(payload), {
    vapidDetails, TTL: ttl, timeout: 6_000, urgency,
    // Apple can reject the HTTP Topic. The payload still carries the device-side tag.
    ...(apple ? {} : { topic: payload.tag }),
  });
}

export function pushErrorStatus(error: unknown) {
  return error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 0;
}

export function pushErrorReason(error: unknown, endpoint: string): string | null {
  if (!error || typeof error !== 'object' || !('body' in error) || typeof error.body !== 'string' || error.body.length > 1024) return null;
  try {
    if (!isApplePushHost(new URL(endpoint).hostname)) return null;
    const reason = JSON.parse(error.body)?.reason;
    return typeof reason === 'string' && applePushReasons.has(reason) ? reason : null;
  } catch {
    return null;
  }
}
