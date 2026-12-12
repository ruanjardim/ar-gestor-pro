import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { billingAlertText, billingLocalTime, defaultBillingPreferences, isBillingTime, selectBillingAlerts, summarizeBillingAlerts } from '../lib/billing-alerts.ts';
import { billingVapidDetails, parseDeviceSubscription, parsePushEndpoint, serializeBillingPush, validBillingCronSecret } from '../lib/billing-push-transport.ts';
import { chargeAllowed, cycleCharge, type BillingClientState, type Coverage } from '../lib/subscription-billing.ts';

void test('alertas usam o horário civil de São Paulo e filtram tipos configurados', () => {
  assert.equal(billingLocalTime(new Date('2026-12-09T11:00:00Z')), '08:00');
  assert.equal(billingLocalTime(new Date('2026-12-10T02:59:00Z')), '23:59');
  assert.equal(isBillingTime('24:00'), false);
  assert.equal(isBillingTime('08:00'), true);
  const result = selectBillingAlerts({ late: 6, overdueCents: 9250, today: 1, tomorrow: 2 }, { ...defaultBillingPreferences, late: false });
  assert.deepEqual(result, { late: 0, overdueCents: 0, today: 1, tomorrow: 2 });
  assert.equal(billingAlertText(result), '1 vencimento hoje · 2 vencimentos amanhã');
  assert.equal(billingAlertText({ late: 0, overdueCents: 0, today: 0, tomorrow: 0 }), '');
});

void test('o resumo usa valores do ciclo e exclui coberturas pagas, isenções e datas fora da janela', () => {
  const today = '2026-12-09';
  const paid: Coverage = { kind: 'paid', startsOn: '2026-12-01', endsBefore: '2027-01-01' };
  const row = (dueDate: string, billingStatus: BillingClientState['billingStatus'] = 'normal', coverage: Coverage[] = [], amount = 27.39) => ({
    dueDate, eligible: chargeAllowed({ dueDate, amount, billingStatus, billingEndsAt: null }, coverage, today), amount,
  });
  const result = summarizeBillingAlerts([
    row('2026-12-08', 'normal', [], cycleCharge(27.39, { nextRegularCycle: 'quarterly' })),
    row('2026-12-03', 'normal', [paid]), row(today, 'exempt'), row(today), row('2026-12-10'),
    row('2026-12-11'), row('2026-12-07', 'normal', [], 0), row('2027-01-01'),
  ], today);
  assert.deepEqual(result, { late: 1, overdueCents: 8217, today: 1, tomorrow: 1 });
});

void test('inscrições aceitam apenas serviços Push conhecidos, HTTPS e chaves canônicas', () => {
  const url = 'https://web.push.apple.com/pushy-test';
  const p256dh = createECDH('prime256v1').generateKeys().toString('base64url');
  const auth = Buffer.alloc(16, 2).toString('base64url');
  assert.deepEqual(parseDeviceSubscription({ endpoint: url, keys: { p256dh, auth } }), { endpoint: url, keys: { p256dh, auth } });
  assert.equal(parseDeviceSubscription({ endpoint: url, keys: { p256dh, auth: 'sem-chave' } }), null);
  assert.equal(parseDeviceSubscription({ endpoint: url, keys: {
    p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth,
  } }), null);
  assert.equal(parsePushEndpoint('https://web.push.apple.com.example.com/'), null);
  assert.equal(parsePushEndpoint('http://fcm.googleapis.com/fcm/send/foo'), null);
  assert.equal(parsePushEndpoint('https://fcm.googleapis.com:8443/fcm/send/foo'), null);
  assert.equal(parsePushEndpoint('https://127.0.0.1/'), null);
});

void test('a chave VAPID fica estável no servidor e o cron exige o segredo configurado', t => {
  const originals = { vapid: process.env.WEB_PUSH_VAPID_PRIVATE_KEY, credentials: process.env.CREDENTIALS_KEY, automation: process.env.AUTOMATION_SECRET };
  t.after(() => {
    for (const [key, value] of Object.entries({ WEB_PUSH_VAPID_PRIVATE_KEY: originals.vapid, CREDENTIALS_KEY: originals.credentials, AUTOMATION_SECRET: originals.automation })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  process.env.CREDENTIALS_KEY = 'test-only-credential-aaaaaaaaaaaaaaaaaaaaaaa';
  process.env.AUTOMATION_SECRET = 'test-only-automation-bbbbbbbbbbbbbbbbbbbbbbb';
  const details = billingVapidDetails();
  assert.ok(details);
  assert.equal(details.publicKey.length, 87);
  assert.deepEqual(billingVapidDetails(), details);
  assert.notEqual(details.privateKey, process.env.CREDENTIALS_KEY);
  assert.equal(validBillingCronSecret(null), false);
  assert.equal(validBillingCronSecret('other-token'), false);
  assert.equal(validBillingCronSecret(process.env.AUTOMATION_SECRET), true);
  process.env.CREDENTIALS_KEY = '';
  assert.equal(billingVapidDetails(), null);
});

void test('Web Push declarativo mantém conteúdo e destino compatíveis com workers anteriores', () => {
  const alert = { title: 'Vencimento próximo', body: 'Licença vence amanhã. 📅', tag: 'billing-6001', href: '/dashboard?cliente=17' };
  const message = JSON.parse(serializeBillingPush(alert));
  assert.equal(message.web_push, 8030);
  assert.equal(message.title, message.notification.title);
  assert.equal(message.body, alert.body);
  assert.equal(message.body, message.notification.body);
  assert.equal(message.tag, message.notification.tag);
  assert.equal(message.notification.silent, false);
  assert.equal(message.notification.navigate, 'https://argestorpro.com.br/dashboard?cliente=17');
  const oversized = serializeBillingPush({ ...alert, body: '\n📅"'.repeat(1000), href: 'https://example.test/' });
  assert.ok(Buffer.byteLength(oversized) <= 3800);
  const shortened = JSON.parse(oversized);
  assert.equal(shortened.notification.navigate, 'https://argestorpro.com.br/dashboard');
  assert.equal(shortened.notification.body, shortened.body);
  assert.ok(shortened.body.length > 0);
});

void test('o worker exibe notificações legadas e usa uma mensagem visível se o conteúdo falhar', async () => {
  type PushEvent = { data?: { json: () => unknown }; notification?: object; waitUntil: (work: Promise<unknown>) => void };
  const handlers = new Map<string, (event: PushEvent) => void>();
  const displayed: Array<{ title: string; options: NotificationOptions }> = [];
  runInNewContext(readFileSync(new URL('../public/billing-push-worker.js', import.meta.url), 'utf8'), { self: {
    addEventListener: (name: string, handler: (event: PushEvent) => void) => handlers.set(name, handler),
    registration: { showNotification: (title: string, options: NotificationOptions) => {
      displayed.push({ title, options });
      return Promise.resolve();
    } },
  } });
  const handler = handlers.get('push');
  assert.ok(handler);
  const pending: Promise<unknown>[] = [];
  const waitUntil = (work: Promise<unknown>) => { pending.push(work); };
  handler({ data: { json: () => ({ title: 'Pagamento', body: 'Pagamento registrado', tag: 'billing-6001', href: '/dashboard?cliente=17' }) }, waitUntil });
  handler({ data: { json: () => { throw new SyntaxError(); } }, waitUntil });
  handler({ notification: { title: 'Aviso declarativo' }, waitUntil });
  await Promise.all(pending);
  assert.equal(pending.length, 2);
  assert.equal(displayed[0].title, 'Pagamento');
  assert.equal(displayed[0].options.data.href, '/dashboard?cliente=17');
  assert.equal(displayed[1].title, 'AR Gestor Pro');
  assert.equal(displayed[1].options.data.href, '/dashboard');
});
