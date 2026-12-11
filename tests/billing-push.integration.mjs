import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createECDH, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer, request as proxyRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { addDaysToDateKey, addMonthsToDateKey, saoPauloDateKey } from '../lib/business-date.ts';
import { billingPendingPath } from '../lib/billing-alerts.ts';

const dbUrl = process.env.AR_GESTOR_PUSH_TEST_DB_URL;
const repo = fileURLToPath(new URL('../', import.meta.url));
const fixture = new URL('./fixtures/billing-web-push.mjs', import.meta.url);
const notificationRoute = '/api/billing-notifications';
const systemNotificationRoute = '/api/notifications';
const jobRoute = '/api/automation/billing-push';

function subscription(name) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  return { endpoint: `https://fcm.googleapis.com/fcm/send/ar-gestor-qa-${name}`,
    keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

async function serveBrowserOverHttps(origin) {
  const key = process.env.AR_GESTOR_PUSH_TLS_KEY;
  const cert = process.env.AR_GESTOR_PUSH_TLS_CERT;
  assert.ok(key && cert, 'Forneça chave e certificado descartáveis para os testes no Chrome.');
  const proxy = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
    const target = new URL(origin);
    const upstream = proxyRequest({ hostname: target.hostname, port: target.port, path: request.url,
      method: request.method, headers: { ...request.headers, 'x-forwarded-host': request.headers.host, 'x-forwarded-proto': 'https' },
    }, result => { response.writeHead(result.statusCode ?? 502, result.headers); result.pipe(response); });
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  return { proxy, origin: `https://127.0.0.1:${proxy.address().port}` };
}

async function verifyThemeContrast(page) {
  const pairs = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const pairsToCheck = [
      ['--primary-foreground', '--primary'], ['--foreground', '--background'],
      ['--muted-foreground', '--card'], ['--link', '--card'],
      ['--success', '--success-surface'], ['--destructive', '--danger-surface'], ['--warning', '--warning-surface'],
    ];
    return pairsToCheck.map(pair => pair.map(token => style.getPropertyValue(token).trim()));
  });
  const luminance = (hex) => {
    const rgb = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
    const channels = rgb.match(/../g).map(channel => parseInt(channel, 16) / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
  };
  for (const [label, surface] of pairs) {
    const [a, b] = [luminance(label), luminance(surface)].sort((left, right) => right - left);
    assert.ok((a + .05) / (b + .05) >= 4.5, `Contraste insuficiente entre ${label} e ${surface}`);
  }
}

async function capturePage(page, filename) {
  const dir = process.env.AR_GESTOR_PUSH_SCREENSHOTS;
  if (dir && filename) await page.screenshot({ path: join(dir, filename), fullPage: true, animations: 'disabled' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `Página com rolagem horizontal: ${new URL(page.url()).pathname}`);
}

const pendingClientName = 'Helena Prado QA 101';
const pendingRow = page => page.getByRole('row').filter({ hasText: pendingClientName });
const notificationBell = page => page.locator('.topbar').getByRole('button', { name: /^Notificações/ });
const notificationPanel = page => page.getByRole('dialog', { name: 'Notificações', exact: true });

async function checkNotificationLayout(page, engine, widths) {
  const bell = notificationBell(page);
  const panel = notificationPanel(page);
  const shots = process.env.AR_GESTOR_PUSH_SCREENSHOTS;
  const desktop = engine === 'desktop';
  const height = desktop ? 1000 : 844;
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: widths[0], height });
    if (theme === 'dark') await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
    await bell.click();
    await panel.waitFor({ timeout: 10_000 });
    const billingEntry = panel.locator('.notification-entry').filter({ hasText: '1 cliente vencido' });
    try { await billingEntry.waitFor({ timeout: 10_000 }); }
    catch (error) {
      await capturePage(page, `central-${engine}-diagnostico.png`);
      throw new Error(await panel.innerText(), { cause: error });
    }
    assert.equal(await panel.getByText('Receber alertas diários', { exact: true }).count(), 0);
    assert.ok(await panel.getByRole('button', { name: 'Marcar todas como lidas' }).isHidden());
    assert.equal(await panel.getByRole('listitem').count(), 3);
    for (const width of widths) {
      await page.setViewportSize({ width, height });
      // A posição do Popover é recalculada ao atualizar o viewport emulado.
      await page.waitForFunction(({ width, height }) => {
        const box = document.querySelector('.notification-panel')?.getBoundingClientRect();
        return window.innerWidth === width && box && box.left >= 0 && box.right <= width + 1
          && box.top >= 0 && box.bottom <= height + 1;
      }, { width, height }, { timeout: 5000 });
      const box = await panel.boundingBox();
      assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      assert.ok(await panel.locator('.notification-list-area').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      await capturePage(page);
      if (desktop) {
        const trigger = await bell.boundingBox();
        assert.ok(Math.abs(box.x + box.width - (trigger.x + trigger.width)) <= 2);
        assert.ok(box.y >= trigger.y + trigger.height);
      }
      if (shots && (desktop || width === 320)) {
        await panel.screenshot({ path: join(shots, `central-${engine}-${width}-${theme}.png`), animations: 'disabled' });
      }
    }
    if (theme === 'light') {
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
    }
  }
  await panel.getByRole('button', { name: 'Preferências de notificações' }).click();
  await panel.waitFor({ state: 'hidden' });
  const preferences = page.locator('main');
  await preferences.getByRole('heading', { name: 'Notificações', exact: true }).waitFor();
  await preferences.getByLabel('Horário de recebimento').waitFor();
  assert.ok(await preferences.getByLabel('Receber alertas diários').isChecked());
  assert.ok(await preferences.getByText('Fuso horário', { exact: true }).isVisible());
  assert.ok(await preferences.getByText('(America/Sao_Paulo)', { exact: true }).isVisible());
  assert.ok(await preferences.getByRole('heading', { name: 'Notificações neste aparelho' }).isVisible());
  if (!desktop) await page.setViewportSize({ width: 320, height: 844 });
  await capturePage(page, `preferencias-notificacoes-${engine}.png`);
  if (desktop) {
    assert.equal(await preferences.getByLabel('Horário de recebimento').inputValue(), '00:00');
    await preferences.getByLabel('Horário de recebimento').fill('09:45');
    await preferences.getByRole('button', { name: 'Salvar preferências' }).click();
    await preferences.getByText('Preferências de notificação salvas.', { exact: true }).waitFor();
  }
  await page.getByRole('navigation', { name: 'Caminho da página' }).getByRole('button', { name: 'Perfil', exact: true }).click();
  await preferences.getByRole('heading', { name: 'Preferências', exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Notificações', exact: true }).click();
  assert.equal(await preferences.getByLabel('Horário de recebimento').inputValue(), '09:45');
  await page.getByRole('button', { name: 'Ativar tema claro' }).click();
}

async function checkNotificationActions(page) {
  const bell = notificationBell(page);
  const panel = notificationPanel(page);
  await bell.getByText('3', { exact: true }).waitFor();
  await bell.click();
  const license = panel.getByRole('listitem').filter({ hasText: 'App QA 1' });
  await license.getByRole('button', { name: /^Marcar como lida/ }).click();
  await panel.locator('.notification-row[data-unread="false"]').filter({ hasText: 'App QA 1' }).waitFor();
  await bell.getByText('2', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Opções de notificações' }).click();
  await panel.getByRole('button', { name: 'Não lidas', exact: true }).click();
  await license.waitFor({ state: 'hidden' });
  assert.equal(await panel.locator('.notification-row[data-unread="false"]').count(), 0);
  await panel.getByRole('button', { name: 'Todas', exact: true }).click();
  await license.getByRole('button', { name: /Licença de aplicativo a vencer/ }).click();
  const client = page.getByRole('dialog', { name: 'Editar Cliente' });
  assert.equal(await client.getByLabel('Nome completo').inputValue(), pendingClientName);
  await client.getByRole('button', { name: 'Close', exact: true }).click();
  await client.waitFor({ state: 'hidden' });

  await bell.click();
  await panel.locator('.notification-entry').filter({ hasText: '1 cliente vencido' }).click();
  await page.getByRole('heading', { name: 'Cobranças pendentes' }).waitFor();
  await panel.waitFor({ state: 'hidden' });
  await bell.getByText('1', { exact: true }).waitFor();
  await bell.click();
  await panel.getByRole('button', { name: 'Opções de notificações' }).click();
  await panel.getByRole('button', { name: 'Não lidas', exact: true }).click();
  await panel.getByRole('button', { name: 'Marcar todas como lidas' }).click();
  await panel.getByText('Nenhuma notificação não lida', { exact: true }).waitFor();
  assert.equal(await bell.locator('span').count(), 0);
  await page.reload();
  await bell.click();
  await panel.getByRole('listitem').first().waitFor();
  assert.equal(await panel.locator('.notification-row[data-unread="false"]').count(), 3);
}

async function checkNotificationDevicePreferences(page) {
  // O navegador usa um dispositivo simulado. A API e o transporte de teste são os mesmos do restante da integração.
  await page.evaluate(testDevice => {
    let permission = 'default';
    let current = null;
    const registration = { pushManager: {
      getSubscription: async () => current,
      subscribe: async ({ applicationServerKey }) => {
        current = {
          endpoint: testDevice.endpoint,
          options: { applicationServerKey },
          toJSON: () => testDevice,
          unsubscribe: async () => { current = null; return true; },
        };
        return current;
      },
    } };
    Object.defineProperty(window, 'Notification', { configurable: true, value: {
      get permission() { return permission; },
      requestPermission: async () => { permission = 'granted'; return permission; },
    } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      getRegistration: async () => registration,
      register: async () => registration,
      ready: Promise.resolve(registration),
    } });
  }, subscription('browser-preferences'));
  await notificationPanel(page).getByRole('button', { name: 'Preferências de notificações' }).click();
  const preferences = page.locator('main');
  await preferences.getByText('Permissão ainda não concedida', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Ativar neste aparelho' }).click();
  await preferences.getByText('Permissão concedida · Inscrição ativa', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Testar notificação' }).click();
  await preferences.getByText('O teste foi encaminhado ao dispositivo.', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Remover deste aparelho' }).click();
  await preferences.getByText('Inscrição removida deste aparelho.', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Ativar neste aparelho' }).waitFor();
  assert.equal(await preferences.getByLabel('Horário de recebimento').inputValue(), '09:45');
}

async function checkPendingWhatsApp(page) {
  await pendingRow(page).getByRole('button', { name: 'WhatsApp', exact: true }).tap();
  const editor = page.getByRole('dialog', { name: 'Preparar cobrança pelo WhatsApp' });
  await editor.getByRole('textbox', { name: 'Mensagem' }).fill('Mensagem de QA & edição');
  const url = new URL(await editor.getByRole('link', { name: 'Abrir WhatsApp' }).getAttribute('href'));
  assert.equal(url.hostname, 'wa.me');
  assert.equal(url.searchParams.get('text'), 'Mensagem de QA & edição');
  assert.equal(await editor.getByRole('button', { name: 'Confirmar envio manual' }).isDisabled(), true);
  await editor.getByRole('button', { name: 'Close', exact: true }).tap();
  await editor.waitFor({ state: 'hidden' });
}

async function checkEnterpriseDesktop(chromium, executablePath, origin, password) {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'pt-BR', ignoreHTTPSErrors: true,
      colorScheme: 'light', reducedMotion: 'reduce' });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    await page.goto(origin);
    await page.getByRole('heading', { name: 'Gestão de clientes, cobranças e financeiro.' }).waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await page.locator(':focus').innerText(), 'Ir para o conteúdo');
    await verifyThemeContrast(page);
    await capturePage(page, 'landing-light.png');
    await page.getByRole('link', { name: 'Acessar plataforma' }).click();
    await page.getByText(`Versão ${version}`, { exact: true }).waitFor();
    await capturePage(page, 'login-light.png');
    await page.getByLabel('E-mail', { exact: true }).fill('push-11@example.test');
    await page.getByLabel('Senha', { exact: true }).fill(password);
    const [loginResponse] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth' && response.request().method() === 'POST', { timeout: 7000 }),
      page.getByRole('button', { name: 'Entrar', exact: true }).click(),
    ]);
    assert.equal(loginResponse.status(), 200, JSON.stringify(await loginResponse.json()));
    try {
      await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor({ timeout: 7000 });
    } catch (error) {
      await capturePage(page, 'auth-diagnostico.png');
      const cookieNames = (await page.context().cookies()).map(item => item.name).join(', ');
      throw new Error(`Login concluído, mas o dashboard não abriu. Caminho ${new URL(page.url()).pathname} · Cookies ${cookieNames} · ${pageErrors.join(' | ')}`, { cause: error });
    }
    await capturePage(page, 'dashboard-light.png');
    await checkNotificationLayout(page, 'desktop', [1440]);

    await page.getByRole('button', { name: 'Recolher navegação' }).click();
    await page.getByRole('button', { name: 'Abrir navegação' }).click();
    await page.getByRole('button', { name: 'Meus Clientes', exact: true }).click();
    await page.getByLabel('Buscar cliente por nome ou telefone').fill('QA 101');
    await page.getByRole('row').filter({ hasText: pendingClientName }).waitFor();
    assert.equal(await page.getByText('Cliente QA 102', { exact: true }).count(), 0);
    await page.getByLabel('Ordenar por').selectOption('due');
    await capturePage(page, 'clientes-light.png');
    await page.getByRole('button', { name: 'Cadastrar Cliente', exact: true }).click();
    await page.getByRole('heading', { name: 'Cadastrar cliente' }).waitFor();
    await capturePage(page, 'cadastro-light.png');
    const device = page.locator('.client-device-card').first();
    await device.getByRole('button', { name: 'Selecionar aplicativo', exact: true }).click();
    await page.getByPlaceholder('Buscar aplicativo...').fill('9XTREAM');
    await page.getByRole('option', { name: /9XTREAM 4K/i }).first().click();
    await device.getByRole('button', { name: 'Configurar cobrança anual' }).click();
    const appAmount = device.getByLabel('Valor anual do aplicativo (R$)', { exact: true });
    assert.equal(await appAmount.inputValue(), '12,00');
    await device.getByLabel('Data de ativação', { exact: true }).fill('2028-02-29');
    assert.equal(await device.getByLabel('Vencimento da licença', { exact: true }).inputValue(), '2029-02-28');
    await device.getByLabel('Modalidade de cobrança', { exact: true }).selectOption('exempt');
    assert.ok(await appAmount.isDisabled());
    await capturePage(page, 'cadastro-licenca-light.png');
    await device.getByRole('button', { name: 'Descartar alteração da licença' }).click();

    await page.getByRole('button', { name: 'Financeiro', exact: true }).click();
    await page.getByRole('heading', { name: 'Movimentação realizada por período' }).waitFor();
    await page.getByRole('heading', { name: 'Aplicativos e licenças', exact: true }).waitFor();
    await page.getByText(/Aumento.*25%/).waitFor();
    await capturePage(page, 'financeiro-light.png');
    await page.getByRole('button', { name: /Saldo disponível/ }).press('Enter');
    await page.getByRole('heading', { name: 'Saldo disponível · lançamentos' }).waitFor();
    assert.equal(await page.locator('.enterprise-finance-indicator').count(), 10);
    const financeMenu = page.getByRole('button', { name: 'Financeiro', exact: true });
    if ((await financeMenu.getAttribute('aria-expanded')) !== 'true') await financeMenu.click();
    await page.getByRole('button', { name: 'Contas a pagar', exact: true }).click();
    await page.getByRole('heading', { name: 'Contas a pagar', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Nova obrigação' }).click();
    const createTitle = page.getByRole('dialog');
    await createTitle.getByLabel('Descrição', { exact: true }).fill('Despesa da validação');
    await createTitle.getByLabel('Valor (R$)', { exact: true }).fill('100,01');
    await createTitle.getByLabel('Nome da categoria', { exact: true }).fill('Software QA');
    await createTitle.getByRole('button', { name: 'Salvar operação' }).click();
    const obligation = page.getByRole('row').filter({ hasText: 'Despesa da validação' });
    await obligation.getByRole('button', { name: 'Ver título' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Registrar baixa' }).click();
    await page.getByRole('dialog').getByLabel('Principal da baixa (R$)', { exact: true }).fill('40,00');
    await page.getByRole('dialog').getByRole('button', { name: 'Salvar operação' }).click();
    await obligation.getByText('Parcial', { exact: true }).waitFor();
    await obligation.getByText('R$ 60,01').waitFor();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Exportar CSV' }).click();
    assert.equal((await download).suggestedFilename(), 'titulos-financeiros.csv');
    await page.getByRole('button', { name: 'Inteligência de Negócios', exact: true }).click();
    await page.getByRole('heading', { name: 'Inteligência de Negócios', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Evolução mensal das receitas', exact: true }).waitFor();
    assert.ok(await page.locator('.finance-bi-grid .recharts-surface').count() > 0);
    await capturePage(page, 'bi-light.png');
    await page.getByLabel('Categoria', { exact: true }).selectOption({ label: 'Software QA' });
    await page.locator('.finance-bi-grid').getByText('Sem dados disponíveis para os filtros selecionados.').first().waitFor();
    await page.getByRole('button', { name: 'Sobre o sistema', exact: true }).click();
    await page.getByRole('heading', { name: 'Histórico de atualizações' }).waitFor();
    await page.getByText(version, { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
    await verifyThemeContrast(page);
    await capturePage(page, 'sobre-dark.png');
    await financeMenu.click();
    await page.getByRole('heading', { name: 'Movimentação realizada por período' }).waitFor();
    const tick = page.locator('.finance-chart .recharts-cartesian-axis-tick-value').first();
    await tick.waitFor({ state: 'visible' });
    assert.equal(await tick.evaluate(node => getComputedStyle(node).fill),
      await page.locator('.enterprise-finance-card .finance-muted').first().evaluate(node => getComputedStyle(node).color));
    await capturePage(page, 'financeiro-desktop-dark.png');
    await page.getByRole('button', { name: 'Inteligência de Negócios', exact: true }).click();
    await page.getByRole('heading', { name: 'Resultado mensal', exact: true }).waitFor();
    await capturePage(page, 'bi-desktop-dark.png');
    await page.reload();
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    assert.ok(await page.locator('html').evaluate(root => root.classList.contains('theme-dark')));
    await capturePage(page, 'dashboard-dark.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await capturePage(page, 'dashboard-mobile.png');
    await page.getByRole('button', { name: 'Abrir navegação' }).click();
    await page.getByRole('button', { name: 'Financeiro', exact: true }).click();
    await page.getByRole('heading', { name: 'Movimentação realizada por período' }).waitFor();
    await capturePage(page, 'financeiro-mobile.png');
    await page.getByRole('button', { name: 'Abrir navegação' }).click();
    if ((await financeMenu.getAttribute('aria-expanded')) !== 'true') await financeMenu.click();
    await page.getByRole('button', { name: 'Contas a pagar', exact: true }).click();
    await page.getByRole('row').filter({ hasText: 'Despesa da validação' }).waitFor();
    await capturePage(page, 'contas-a-pagar-mobile.png');
    await page.getByRole('button', { name: 'Abrir navegação' }).click();
    await page.getByRole('button', { name: 'Inteligência de Negócios', exact: true }).click();
    await page.getByRole('heading', { name: 'Resultado mensal', exact: true }).waitFor();
    await capturePage(page, 'bi-mobile-dark.png');
    await page.getByRole('button', { name: 'Ativar tema claro' }).click();
    assert.ok(await page.locator('html').evaluate(root => root.classList.contains('theme-light')));
    await capturePage(page, 'bi-mobile-light.png');
    await page.getByRole('button', { name: 'Abrir navegação' }).click();
    await financeMenu.click();
    await page.getByRole('heading', { name: 'Movimentação realizada por período' }).waitFor();
    await capturePage(page, 'financeiro-mobile-light.png');
  } finally { await browser.close(); }
}

async function checkDashboard(apiOrigin, cookie, password) {
  const modules = process.env.AR_GESTOR_PUSH_BROWSER_MODULES;
  const executablePath = process.env.AR_GESTOR_PUSH_CHROME;
  if (!modules || !executablePath) return;
  const require = createRequire(import.meta.url);
  const { chromium, webkit, devices } = require(join(modules, 'playwright'));
  const { proxy, origin } = await serveBrowserOverHttps(apiOrigin);
  const session = { name: 'ar_session', value: cookie.slice('ar_session='.length), url: origin, httpOnly: true, secure: true };
  let context;
  try {
    await checkEnterpriseDesktop(chromium, executablePath, origin, password);
    context = await chromium.launchPersistentContext('', { executablePath, headless: true,
      ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1,
      colorScheme: 'light', ignoreHTTPSErrors: true });
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(12_000);
    const pending = billingPendingPath;
    await page.goto(origin + pending);
    await page.waitForURL(url => url.pathname === '/login' && url.searchParams.get('next') === pending);
    await page.getByRole('heading', { name: 'Entrar no AR Gestor Pro' }).waitFor();
    await capturePage(page, 'login-mobile.png');
    await context.addCookies([session]);
    await page.goto(origin + pending);
    await page.getByRole('heading', { name: 'Cobranças pendentes' }).waitFor();
    await checkPendingWhatsApp(page);
    await page.goto(origin + '/dashboard');
    await checkNotificationLayout(page, 'chrome', [320, 375, 390, 430]);

    if (process.env.AR_GESTOR_PUSH_WEBKIT === '1') {
      const iphone = await webkit.launch({ headless: true });
      try {
        const appleContext = await iphone.newContext({ ...devices['iPhone 12'], deviceScaleFactor: 1,
          colorScheme: 'light', ignoreHTTPSErrors: true });
        await appleContext.addCookies([session]);
        const applePage = await appleContext.newPage();
        applePage.setDefaultTimeout(12_000);
        await applePage.goto(origin + '/dashboard');
        await checkNotificationLayout(applePage, 'webkit', [320, 375, 390, 430]);
      } finally { await iphone.close(); }
    }
    await checkNotificationActions(page);
    await checkNotificationDevicePreferences(page);
    return true;
  } finally {
    await context?.close();
    proxy.closeAllConnections();
    await new Promise(resolve => proxy.close(resolve));
  }
}

void test('central com MySQL descartável, Web Push, proteção por empresa e WhatsApp manual', {
  skip: !dbUrl && 'Configure um servidor MySQL local descartável pelo AR_GESTOR_PUSH_TEST_DB_URL.',
  timeout: process.env.AR_GESTOR_PUSH_WEBKIT === '1' ? 240_000 : 150_000,
}, async () => {
  const url = new URL(dbUrl);
  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port && ['', '/'].includes(url.pathname) && !url.search);
  const database = `ar_push_qa_${randomBytes(6).toString('hex')}`;
  const admin = await mysql.createConnection(url.href);
  const received = [];
  const mockPush = createServer((request, response) => {
    let size = 0;
    request.on('data', chunk => { size += chunk.length; });
    request.on('end', () => {
      received.push({ path: request.url, size, vapid: request.headers.authorization?.startsWith('vapid ') });
      response.writeHead(request.url.endsWith('-expired') ? 410 : 201).end();
    });
  });
  mockPush.listen(0, '127.0.0.1');
  await once(mockPush, 'listening');
  const port = Number(process.env.AR_GESTOR_PUSH_TEST_PORT ?? '33638');
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const origin = `http://127.0.0.1:${port}`;
  const secret = randomBytes(32).toString('hex');
  let conn;
  let app;
  let created = false;
  let logs = '';
  const signal = () => AbortSignal.timeout(12_000);
  const request = async (path, { body, cookie, cron } = {}) => {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET', signal: signal(),
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}),
        ...(cron ? { 'x-ar-automation-secret': secret } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, cookie: response.headers.get('set-cookie'), body: await response.json() };
  };
  try {
    await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    created = true;
    url.pathname = database;
    conn = await mysql.createConnection(url.href);
    const base = new URL('../drizzle/', import.meta.url);
    for (const file of (await readdir(base)).filter(name => /^000[0-6]_.+\.sql$/.test(name)).sort()) {
      for (const statement of (await readFile(new URL(file, base), 'utf8')).split('--> statement-breakpoint')) {
        if (statement.trim()) await conn.query(statement);
      }
    }
    const env = { ...process.env, DATABASE_URL: url.href, CREDENTIALS_KEY: randomBytes(32).toString('hex'), WEB_PUSH_VAPID_PRIVATE_KEY: '',
      AUTOMATION_SECRET: secret, AR_GESTOR_PUSH_CAPTURE_PORT: String(mockPush.address().port), NEXT_TELEMETRY_DISABLED: '1' };
    const migrate = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    assert.equal(migrate.status, 0, migrate.stderr);
    const today = saoPauloDateKey();
    const stamp = new Date().toISOString();
    const password = randomBytes(20).toString('hex');
    const salt = randomBytes(16);
    const hash = `pbkdf2$100000$${salt.toString('base64')}$${pbkdf2Sync(password, salt, 100_000, 32, 'sha256').toString('base64')}`;
    for (const id of [11, 12, 13]) {
      await conn.execute('INSERT INTO organizations (id,name,slug,created_at) VALUES (?,?,?,?)', [id, `QA ${id}`, `push-${id}`, stamp]);
      await conn.execute("INSERT INTO users (id,organization_id,name,email,password_hash,role,created_at) VALUES (?,?,?,?,?,'master',?)",
        [id, id, `QA ${id}`, `push-${id}@example.test`, hash, stamp]);
    }
    await conn.execute("INSERT INTO users (id,organization_id,name,email,password_hash,role,created_at) VALUES (14,11,'QA 14','push-14@example.test',?,'member',?)",
      [hash, stamp]);
    await conn.execute('UPDATE users SET finance_access=1 WHERE id=11');
    for (const [date, amount] of [[today, 125], [addMonthsToDateKey(today, -1, 1), 100]]) {
      await conn.execute(
        "INSERT INTO financial_transactions (organization_id,created_by,type,category,description,amount,transaction_date,status,created_at) VALUES (11,11,'income','QA','Receita de teste',?,?,'realized',?)",
        [amount,date,stamp],
      );
    }
    for (const [id, org, offset, amount] of [[101, 11, -2, 49.90], [102, 11, 0, 25], [103, 11, 1, 30], [104, 11, -1, 90], [105, 11, 30, 90], [201, 12, -8, 210]]) {
      await conn.execute('INSERT INTO clients (id,organization_id,name,phone,observation,due_date,amount) VALUES (?,?,?,?,?,?,?)',
        [id, org, id === 101 ? pendingClientName : `Cliente QA ${id}`, `21900000${id}`, '', addDaysToDateKey(today, offset), amount]);
    }
    await conn.execute(`INSERT INTO client_devices (organization_id,client_id,tv,app,mac_address,device,sort_order,created_at)
      VALUES (11,101,'Samsung','App QA 1','AA:00:00:00:00:01','123456',0,?),
        (11,101,'LG','App QA 2','AA:00:00:00:00:02','654321',1,?)`, [stamp, stamp]);
    for (const [order, offset] of [[0, 3], [1, -3]]) {
      await conn.execute(`INSERT INTO device_app_licenses (organization_id,client_id,device_id,app,activated_on,expires_on,created_at)
        SELECT organization_id,client_id,id,app,?,?,? FROM client_devices WHERE client_id=101 AND sort_order=?`,
      [addMonthsToDateKey(today, -12), addDaysToDateKey(today, offset), new Date(Date.now() - 2 * 86_400_000).toISOString(), order]);
    }
    await conn.execute(`INSERT INTO subscription_events
      (organization_id,client_id,action,reason,starts_on,ends_before,coverage_kind,request_id,request_hash,before_state,after_state,created_at)
      VALUES (11,104,'advance','Cobertura de teste',?,?,'paid',?,'qa','{}','{}',?)`,
    [addDaysToDateKey(today, -3), addDaysToDateKey(today, 3), randomUUID(), stamp]);

    app = spawn(process.execPath, ['--import', fixture.href, 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
      { cwd: repo, env, windowsHide: true });
    for (const stream of [app.stdout, app.stderr]) stream.on('data', chunk => { logs = (logs + chunk.toString()).slice(-4000); });
    let healthy = false;
    for (let count = 0; count < 55 && app.exitCode === null; count += 1) {
      try {
        const health = await request('/api/health');
        if (health.body.checks?.billingPush) { healthy = true; break; }
      } catch { /* o servidor ainda está iniciando */ }
      await delay(250);
    }
    assert.ok(healthy, logs);
    const login = async id => {
      const response = await request('/api/auth', { body: { action: 'login', email: `push-${id}@example.test`, password } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.cookie.split(';')[0];
    };
    const [owner, other, empty, teammate] = await Promise.all([login(11), login(12), login(13), login(14)]);
    const action = (cookie, body) => request(notificationRoute, { cookie, body });
    const read = cookie => request(notificationRoute, { cookie });
    assert.equal((await read()).status, 401);
    assert.equal((await request(systemNotificationRoute)).status, 401);
    assert.equal((await request(jobRoute, { body: {} })).status, 401);
    assert.deepEqual((await read(owner)).body.preferences, { enabled: false, sendAt: '08:00', late: true, today: true, tomorrow: true });
    const device = subscription('active');
    const expired = subscription('expired');
    assert.equal((await action(owner, { action: 'subscribe', subscription: device })).status, 200);
    assert.equal((await action(owner, { action: 'subscribe', subscription: expired })).status, 200);
    assert.equal((await action(empty, { action: 'subscribe', subscription: subscription('without-bills') })).status, 200);
    assert.equal((await action(empty, { action: 'preferences', preferences: { enabled: true, sendAt: '00:00', late: true, today: true, tomorrow: true } })).status, 200);
    assert.equal((await action(other, { action: 'subscribe', subscription: device })).status, 409);
    assert.equal((await action(other, { action: 'test', endpoint: device.endpoint })).status, 409);
    assert.equal((await action(owner, { action: 'test', endpoint: device.endpoint })).status, 200);
    assert.equal((await action(owner, { action: 'test', endpoint: device.endpoint })).status, 429);
    const save = await action(owner, { action: 'preferences', preferences: { enabled: true, sendAt: '00:00', late: true, today: true, tomorrow: true } });
    assert.equal(save.status, 200);
    const runs = await Promise.all([1, 2].map(() => request(jobRoute, { body: {}, cron: true })));
    assert.ok(runs.every(result => result.status === 200), JSON.stringify(runs.map(result => result.body)) + logs);
    assert.equal(runs.reduce((sum, run) => sum + (run.body.created ?? 0), 0), 1);
    assert.equal(runs.reduce((sum, run) => sum + (run.body.sent ?? 0), 0), 1);
    assert.equal((await request(jobRoute, { body: {}, cron: true })).body.created, 0);
    assert.equal(received.length, 3);
    assert.ok(received.every(push => push.vapid && push.size > 15));
    assert.equal((await action(owner, { action: 'device', endpoint: expired.endpoint })).body.registered, false);

    const inbox = (await read(owner)).body;
    assert.equal(inbox.unread, 1);
    assert.equal(inbox.notifications.length, 1);
    const [notification] = inbox.notifications;
    assert.deepEqual([notification.late, notification.today, notification.tomorrow, notification.overdueCents], [1, 1, 1, 4990]);
    assert.equal(JSON.stringify(notification).includes('Cliente QA'), false);
    assert.equal(JSON.stringify(notification).includes(pendingClientName), false);
    assert.equal((await read(other)).body.unread, 0);
    assert.equal((await read(empty)).body.notifications.length, 0);
    const feed = (await request(systemNotificationRoute, { cookie: owner })).body;
    assert.equal(feed.unread, 3);
    assert.deepEqual(feed.items.map(item => item.kind), ['billing', 'license', 'license']);
    assert.deepEqual(feed.items.map(item => item.createdAt), feed.items.map(item => item.createdAt).sort().reverse());
    const settings = (await request(notificationRoute + '?view=preferences', { cookie: owner })).body;
    assert.deepEqual(settings.preferences, inbox.preferences);
    assert.equal(Object.hasOwn(settings, 'notifications'), false);
    const licenseKey = feed.items.find(item => item.kind === 'license').key;
    const markLicense = { action: 'read', key: licenseKey };
    const [isolated, sharedCompany] = await Promise.all([
      request(systemNotificationRoute, { cookie: other }), request(systemNotificationRoute, { cookie: teammate }),
    ]);
    assert.equal(isolated.body.items.length, 0);
    assert.equal(sharedCompany.body.unread, 2);
    assert.equal((await request(systemNotificationRoute, { cookie: other, body: markLicense })).status, 200);
    assert.equal((await request(systemNotificationRoute, { cookie: teammate, body: markLicense })).status, 200);
    const [receipt] = await conn.query('SELECT organization_id, user_id FROM notification_reads WHERE notification_key=?', [licenseKey]);
    assert.deepEqual(receipt.map(row => [row.organization_id, row.user_id]), [[11, 14]]);
    assert.equal((await request(systemNotificationRoute + '?view=unread', { cookie: teammate })).body.unread, 1);
    assert.equal((await request(systemNotificationRoute + '?view=count', { cookie: owner })).body.unread, 3);
    await action(other, { action: 'read', id: notification.id });
    assert.equal((await read(owner)).body.unread, 1);
    if (await checkDashboard(origin, owner, password)) {
      assert.equal((await request(systemNotificationRoute + '?view=count', { cookie: owner })).body.unread, 0);
    }
    const readByTeammate = new Date().toISOString();
    for (let days = 1; days <= 26; days++) {
      const billingDay = addDaysToDateKey(today, -days);
      await conn.execute(`INSERT INTO billing_push_notifications
        (organization_id,user_id,billing_day,late,due_today,due_tomorrow,overdue_cents,created_at,read_at)
        VALUES (11,14,?,0,1,0,0,?,?)`, [billingDay, billingDay + 'T12:00:00.000Z', days === 26 ? null : readByTeammate]);
    }
    const older = (await request(systemNotificationRoute + '?page=2', { cookie: teammate })).body;
    assert.equal(older.page, 2);
    assert.equal(older.pages, 2);
    assert.equal(older.items.length, 3);
    const unreadOnly = (await request(systemNotificationRoute + '?view=unread', { cookie: teammate })).body;
    assert.equal(unreadOnly.unread, 2);
    assert.equal(unreadOnly.items.length, 2);
    assert.ok(unreadOnly.items.some(item => item.createdAt.startsWith(addDaysToDateKey(today, -26))));
    assert.equal((await request(systemNotificationRoute, { cookie: teammate, body: { action: 'readAll' } })).status, 200);
    assert.equal((await request(systemNotificationRoute + '?view=unread', { cookie: teammate })).body.unread, 0);
    await action(owner, { action: 'readAll' });
    assert.equal((await read(owner)).body.unread, 0);

    const prepared = await request('/api/whatsapp?action=prepareClient&clientId=101', { cookie: owner });
    assert.equal(prepared.status, 200);
    assert.ok(prepared.body.message.includes(pendingClientName));
    const [emptyLogs] = await conn.query('SELECT id FROM message_logs');
    assert.equal(emptyLogs.length, 0);
    const confirm = { action: 'confirmAssisted', clientId: 101, phone: prepared.body.phone, message: prepared.body.message, confirmationId: randomUUID() };
    assert.equal((await request('/api/whatsapp', { cookie: other, body: confirm })).status, 404);
    assert.equal((await request('/api/whatsapp', { cookie: owner, body: confirm })).status, 200);
    assert.equal((await request('/api/whatsapp', { cookie: owner, body: confirm })).status, 200);
    const [history] = await conn.query('SELECT status FROM message_logs');
    assert.deepEqual(history.map(row => row.status), ['manual_confirmed']);
    assert.equal((await action(owner, { action: 'unsubscribe', endpoint: device.endpoint })).status, 200);
    assert.equal((await action(owner, { action: 'device', endpoint: device.endpoint })).body.registered, false);
  } finally {
    if (app?.exitCode === null) { app.kill(); await once(app, 'exit').catch(() => undefined); }
    mockPush.closeAllConnections();
    await new Promise(resolve => mockPush.close(resolve));
    await conn?.end();
    if (created) await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});
