self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('pushsubscriptionchange', event => {
  if (!event.oldSubscription || !event.newSubscription) return;
  event.waitUntil(fetch('/api/billing-notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
    body: JSON.stringify({ action: 'renew', previousEndpoint: event.oldSubscription.endpoint, subscription: event.newSubscription.toJSON() }),
  }).catch(() => undefined));
});

self.addEventListener('push', event => {
  // Quando o navegador já preparou a notificação declarativa, ele mesmo a exibe.
  if (event.notification) return;
  let payload = null;
  try {
    payload = event.data?.json();
  } catch { /* Mesmo sem conteúdo legível, o push deve ser visível. */ }
  const valid = typeof payload?.title === 'string' && payload.title.trim() && typeof payload.body === 'string'
    && typeof payload.tag === 'string' && /^(?:billing-(?:\d+|push-test)|operational-\d+|test-[a-z0-9-]{1,26})$/.test(payload.tag);
  event.waitUntil(self.registration.showNotification(valid ? payload.title : 'AR Gestor Pro', {
    body: valid ? payload.body : 'Você recebeu uma atualização.',
    icon: '/pwa/core-192.png?v=3',
    tag: valid ? payload.tag : 'ar-gestor-update',
    lang: 'pt-BR',
    silent: false,
    data: { href: safeNotificationPath(valid ? payload.href : undefined) },
    timestamp: valid && Number.isFinite(payload.timestamp) ? payload.timestamp : Date.now(),
    vibrate: [140, 80, 140],
  }));
});

function safeNotificationPath(value) {
  return typeof value === 'string' && /^\/dashboard(?:\?(?:cobrancas=pendentes|cliente=[1-9]\d{0,9}|financeiro=(?:payable|receivable|movements)(?:&lancamento=[1-9]\d{0,9})?))?$/.test(value)
    ? value : '/dashboard';
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(safeNotificationPath(event.notification.data?.href), self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(windowClient => windowClient.url === target);
    if (existing) { await existing.focus(); return; }
    const app = windows.find(windowClient => windowClient.url.startsWith(self.location.origin + '/dashboard'));
    if (app) {
      const navigated = await app.navigate(target).catch(() => null);
      if (navigated) { await navigated.focus(); return; }
    }
    await self.clients.openWindow(target);
  })());
});
