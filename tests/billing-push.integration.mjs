import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createECDH, createHash, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { addDaysToDateKey, addMonthsToDateKey, saoPauloDateKey } from '../lib/business-date.ts';
import { billingPendingPath } from '../lib/billing-alerts.ts';
import { serveBrowserOverHttps } from './fixtures/browser-https.mjs';

const dbUrl = process.env.AR_GESTOR_PUSH_TEST_DB_URL;
const repo = fileURLToPath(new URL('../', import.meta.url));
const fixture = new URL('./fixtures/billing-web-push.mjs', import.meta.url);
const notificationRoute = '/api/billing-notifications';
const systemNotificationRoute = '/api/notifications';
const jobRoute = '/api/automation/billing-push';
const documentRoute = '/api/finance/documents';
const documentKey = '35261212345678000190550010000000421000000001';
const invoiceXml = Buffer.from('<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe' + documentKey + '">' +
  '<ide><nNF>42</nNF><mod>55</mod><natOp>Materiais QA</natOp><dEmi>2026-12-10</dEmi></ide>' +
  '<emit><CNPJ>12345678000190</CNPJ><xNome>Loja QA</xNome></emit><total><ICMSTot><vNF>130.00</vNF></ICMSTot></total></infNFe></NFe>');

function samplePdf(lines, jpeg) {
  const stream = jpeg ? 'q 400 0 0 270 18 90 cm /Im0 Do Q'
    : 'BT /F1 16 Tf 30 600 Td 26 TL ' + lines.map(line => '(' + line + ') Tj T*').join(' ') + ' ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 660] /Contents 4 0 R /Resources ' +
      (jpeg ? '<< /XObject << /Im0 5 0 R >> >> >>' : '<< /Font << /F1 5 0 R >> >> >>'),
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    jpeg ? Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width 1000 /Height 675 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
      jpeg.length + ' >>\nstream\n'), jpeg, Buffer.from('\nendstream')]) : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const chunks = [Buffer.from('%PDF-1.7\n')];
  const offsets = [0];
  let length = chunks[0].length;
  for (const [position, object] of objects.entries()) {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from((position + 1) + ' 0 obj\n'), Buffer.from(object), Buffer.from('\nendobj\n')]);
    chunks.push(chunk);
    length += chunk.length;
  }
  chunks.push(Buffer.from('xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + length + '\n%%EOF\n'));
  return Buffer.concat(chunks);
}

async function checkDocumentReading(page, { images = true } = {}) {
  await page.getByRole('button', { name: 'Digitalizar documento', exact: true }).click();
  const scan = page.getByRole('dialog', { name: 'Digitalizar documento', exact: true });
  await scan.getByRole('button', { name: 'Tirar foto', exact: true }).waitFor();
  assert.equal(await scan.locator('input[capture]').getAttribute('capture'), 'environment');
  const pdf = samplePdf(['NOTA FISCAL DE TESTE', 'Fornecedor: Loja QA', 'Valor total: R$ 130,00', 'Vencimento: 25/12/2026', 'Emissao: 10/12/2026']);
  const upload = async (name, mimeType, buffer) => {
    await scan.locator('input[type=file]').first().setInputFiles({ name, mimeType, buffer });
    await scan.getByText(name, { exact: true }).waitFor();
    await scan.getByLabel('Valor total (R$)', { exact: true }).waitFor({ timeout: 55_000 });
  };
  await upload('nota.pdf', 'application/pdf', pdf);
  assert.equal(await scan.getByLabel('Valor total (R$)', { exact: true }).inputValue(), '130,00', await scan.innerText());
  assert.equal(await scan.getByLabel('Vencimento', { exact: true }).inputValue(), '2026-12-25');
  await upload('nota.xml', 'application/xml', invoiceXml);
  assert.equal(await scan.getByLabel('Chave de acesso da nota fiscal', { exact: true }).inputValue(), documentKey);
  assert.equal(await scan.getByLabel('Fornecedor ou beneficiário', { exact: true }).inputValue(), 'Loja QA');
  if (images) {
    const jpeg = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1000;
      canvas.height = 675;
      const g = canvas.getContext('2d');
      g.fillStyle = 'white'; g.fillRect(0, 0, 1000, 675);
      g.fillStyle = '#202020'; g.font = '44px Arial';
      ['COMPROVANTE PIX', 'Beneficiário: Loja QA', 'Valor: R$ 97,50', 'Data da transação: 10/12/2026', 'Descrição: Teste de OCR']
        .forEach((line, index) => g.fillText(line, 50, 80 + index * 85));
      return canvas.toDataURL('image/jpeg', .95).split(',')[1];
    }), 'base64');
    await upload('pix.jpg', 'image/jpeg', jpeg);
    assert.equal(await scan.getByLabel('Valor total (R$)', { exact: true }).inputValue(), '97,50', await scan.innerText());
    assert.equal(await scan.getByLabel('Tipo de documento', { exact: true }).inputValue(), 'pix');
    await upload('digitalizado.pdf', 'application/pdf', samplePdf([], jpeg));
    assert.equal(await scan.getByLabel('Valor total (R$)', { exact: true }).inputValue(), '97,50', await scan.innerText());
    await upload('sem-leitura.png', 'image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64'));
    assert.equal(await scan.getByLabel('Valor total (R$)', { exact: true }).inputValue(), '');
  }
  assert.ok(await scan.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await capturePage(page);
  if (images) {
    await upload('nota-anexo.pdf', 'application/pdf', pdf);
    await scan.getByLabel('Como usar este documento').selectOption('link');
    const options = scan.getByLabel('Lançamento de destino');
    const title = await options.getByRole('option', { name: /Imposto QA/ }).getAttribute('value');
    await options.selectOption(title);
    const [saved] = await Promise.all([
      page.waitForResponse(value => new URL(value.url()).pathname === documentRoute && value.request().method() === 'PUT'),
      scan.getByRole('button', { name: 'Confirmar vínculo', exact: true }).click(),
    ]);
    assert.equal(saved.status(), 200, await saved.text());
  } else {
    await scan.getByRole('button', { name: 'Cancelar', exact: true }).click();
  }
  await scan.waitFor({ state: 'hidden' });
}

function subscription(name, apple = false) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const origin = apple ? 'https://web.push.apple.com' : 'https://fcm.googleapis.com/fcm/send';
  return { endpoint: `${origin}/ar-gestor-qa-${name}`,
    keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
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
    const billingEntry = panel.locator('.notification-entry').filter({ hasText: pendingClientName }).first();
    try { await billingEntry.waitFor({ timeout: 10_000 }); }
    catch (error) {
      await capturePage(page, `central-${engine}-diagnostico.png`);
      throw new Error(await panel.innerText(), { cause: error });
    }
    assert.equal(await panel.getByText('Receber alertas diários', { exact: true }).count(), 0);
    assert.ok(await panel.getByRole('button', { name: 'Marcar todas como lidas' }).isHidden());
    assert.ok(await panel.getByRole('listitem').count() >= 6);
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
  await preferences.getByText('Service Worker', { exact: true }).waitFor();
  assert.ok(await preferences.getByRole('heading', { name: 'Este aparelho' }).isVisible());
  assert.ok(await preferences.getByText(/08h00, horário de Brasília/).isVisible());
  assert.equal(await preferences.getByLabel('Receber alertas diários').count(), 0);
  if (!desktop) await page.setViewportSize({ width: 320, height: 844 });
  await capturePage(page, 'preferencias-notificacoes-' + engine + '.png');
  await page.getByRole('navigation', { name: 'Caminho da página' }).getByRole('button', { name: 'Perfil', exact: true }).click();
  await preferences.getByRole('heading', { name: 'Preferências', exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Notificações', exact: true }).click();
  await preferences.getByText('Dispositivos registrados', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Ativar tema claro' }).click();
}

async function checkNotificationActions(page) {
  const bell = notificationBell(page);
  const panel = notificationPanel(page);
  await bell.click();
  const account = panel.getByRole('listitem').filter({ hasText: 'Imposto QA' });
  await account.getByRole('button', { name: /^Marcar como lida/ }).click();
  await panel.locator('.notification-row[data-unread="false"]').filter({ hasText: 'Imposto QA' }).waitFor();
  await panel.getByRole('button', { name: 'Opções de notificações' }).click();
  const filter = panel.getByLabel('Filtrar notificações');
  await filter.selectOption('unread');
  await account.waitFor({ state: 'hidden' });
  await filter.selectOption('payable');
  await account.locator('.notification-entry').click();
  const record = page.getByRole('dialog', { name: 'Imposto QA', exact: true });
  await record.waitFor();
  await record.getByRole('button', { name: 'Close', exact: true }).click();
  await record.waitFor({ state: 'hidden' });

  await bell.click();
  await panel.getByRole('button', { name: 'Opções de notificações' }).click();
  await panel.getByLabel('Filtrar notificações').selectOption('unread');
  await panel.getByRole('button', { name: 'Marcar todas como lidas' }).click();
  await panel.getByText('Nenhuma notificação não lida', { exact: true }).waitFor();
  assert.equal(await bell.locator('span').count(), 0);
  await page.reload();
  await bell.click();
  await panel.getByRole('listitem').first().waitFor();
  assert.ok(await panel.locator('.notification-row[data-unread="false"]').count() >= 6);
  await panel.getByRole('button', { name: 'Opções de notificações' }).click();
  await panel.getByLabel('Filtrar notificações').selectOption({ label: 'Operações do sistema' });
  await panel.getByRole('listitem').filter({ hasText: 'Conta agendada' }).first().waitFor();
}

async function checkNotificationDevicePreferences(page, browser) {
  // O navegador usa um dispositivo simulado. A API e o transporte de teste são os mesmos do restante da integração.
  await page.evaluate(({ testDevice, renewedDevice }) => {
    let permission = 'default';
    let current = null;
    let enrollments = 0;
    const registration = { scope: location.origin + '/', active: { scriptURL: location.origin + '/billing-push-worker.js' }, pushManager: {
      getSubscription: async () => current,
      subscribe: async ({ applicationServerKey }) => {
        if (navigator.userActivation && !navigator.userActivation.isActive) throw new Error('Inscreva diretamente no toque.');
        permission = 'granted';
        const device = enrollments++ === 0 ? testDevice : renewedDevice;
        current = {
          endpoint: device.endpoint,
          options: { applicationServerKey },
          toJSON: () => device,
          unsubscribe: async () => { current = null; return true; },
        };
        return current;
      },
    } };
    Object.defineProperty(window, 'Notification', { configurable: true, value: {
      get permission() { return permission; },
      requestPermission: async () => { throw new Error('O pedido de permissão deve ser iniciado pela inscrição.'); },
    } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    Object.defineProperty(window, 'pushManager', { configurable: true, value: registration.pushManager });
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      getRegistration: async () => registration,
      register: async (path, options) => {
        if (path !== '/billing-push-worker.js?v=2' || options.scope !== '/' || options.updateViaCache !== 'none') {
          throw new Error('O worker vigente deve substituir o cache antigo no mesmo escopo.');
        }
        registration.active.scriptURL = new URL(path, location.origin).href;
        return registration;
      },
      ready: Promise.resolve(registration),
    } });
  }, { testDevice: subscription('preferences-' + browser), renewedDevice: subscription('renewed-' + browser) });
  const panel = notificationPanel(page);
  if (!await panel.isVisible()) await notificationBell(page).click();
  await panel.getByRole('button', { name: 'Preferências de notificações' }).click();
  const preferences = page.locator('main');
  await preferences.getByText('Aguardando autorização', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Ativar neste aparelho' }).click();
  await preferences.getByText(/Ativo · dispositivo/).waitFor();
  assert.equal(await preferences.locator('.notification-diagnostics div').filter({ hasText: 'Versão do Service Worker' }).locator('dd').innerText(), '2');
  assert.equal(await preferences.locator('.notification-diagnostics div').filter({ hasText: 'Escopo do Service Worker' }).locator('dd').innerText(), '/');
  await preferences.getByRole('button', { name: 'Sincronizar este aparelho' }).click();
  await preferences.getByText('Inscrição sincronizada com o servidor.', { exact: true }).waitFor();
  const remote = preferences.getByRole('button', { name: /^Enviar teste para/ });
  assert.ok(await remote.first().isEnabled());
  await preferences.getByRole('button', { name: 'Enviar notificação de teste' }).click();
  await preferences.getByText(/O serviço Web Push aceitou o teste/).waitFor();
  assert.equal(await preferences.locator('.notification-diagnostics div').filter({ hasText: 'Resultado do último disparo' }).locator('dd').innerText(),
    'HTTP 201 · Aceito pelo serviço');
  await preferences.getByRole('button', { name: 'Recriar inscrição' }).click();
  await preferences.getByText('Toque em Ativar neste aparelho para criar uma nova inscrição.', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Ativar neste aparelho' }).click();
  await preferences.getByText(/Ativo · dispositivo/).waitFor();
  await capturePage(page);
  await preferences.getByRole('listitem').filter({ hasText: '· Atual' }).getByRole('button', { name: 'Remover', exact: true }).click();
  await preferences.getByText('Inscrição removida.', { exact: true }).waitFor();
  await preferences.getByRole('button', { name: 'Ativar neste aparelho' }).waitFor();
}

async function checkPendingWhatsApp(page) {
  await pendingRow(page).getByRole('button', { name: /^Abrir cadastro de/ }).tap();
  await page.getByRole('dialog').getByRole('button', { name: 'WhatsApp', exact: true }).tap();
  const editor = page.getByRole('dialog', { name: 'Preparar cobrança pelo WhatsApp' });
  await editor.getByRole('textbox', { name: 'Mensagem' }).fill('Mensagem de QA & edição');
  const url = new URL(await editor.getByRole('link', { name: 'Abrir WhatsApp' }).getAttribute('href'));
  assert.equal(url.hostname, 'wa.me');
  assert.equal(url.searchParams.get('text'), 'Mensagem de QA & edição');
  assert.equal(await editor.getByRole('button', { name: 'Confirmar envio manual' }).isDisabled(), true);
  await editor.getByRole('button', { name: 'Close', exact: true }).tap();
  await editor.waitFor({ state: 'hidden' });
}

async function checkCollectionsInterface(page, widths) {
  const root = page.locator('main');
  await root.getByRole('heading', { name: 'Central de Cobranças', exact: true }).waitFor();
  await root.getByRole('tab', { name: 'Configurações', exact: true }).click();
  await root.getByRole('heading', { name: 'Regras de envio', exact: true }).waitFor();
  assert.equal(await root.getByLabel('Horário · 3 dias antes', { exact: true }).inputValue(), '09:00');
  assert.equal(await root.getByLabel('Horário · Pagamento confirmado', { exact: true }).inputValue(), '09:00');
  assert.equal(await root.getByRole('checkbox', { name: 'Ativar envios automáticos' }).isChecked(), false);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await capturePage(page);
  }
  await root.getByRole('tab', { name: 'Próximos disparos', exact: true }).click();
  await root.getByText('Nenhuma mensagem programada.', { exact: true }).waitFor();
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
    await page.getByRole('searchbox', { name: 'Pesquisar por ID, nome ou telefone' }).fill('QA 101');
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
    await checkDocumentReading(page);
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
    await page.getByRole('button', { name: 'Central de Cobranças', exact: true }).click();
    await checkCollectionsInterface(page, [1440]);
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
    await checkDocumentReading(page, { images: false });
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
  const { chromium, webkit, devices } = require(join(modules, 'playwright-core'));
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
    await page.getByRole('button', { name: 'Cobrar pelo WhatsApp', exact: true }).click();
    await checkCollectionsInterface(page, [320, 375, 390, 430]);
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
        await applePage.getByRole('button', { name: 'Cobrar pelo WhatsApp', exact: true }).click();
        await checkCollectionsInterface(applePage, [320, 390, 430]);
        await applePage.goto(origin + '/dashboard');
        await checkNotificationLayout(applePage, 'webkit', [320, 375, 390, 430]);
        await applePage.goto(origin + '/dashboard?financeiro=payable');
        await applePage.getByRole('heading', { name: 'Contas a pagar', exact: true }).waitFor();
        await checkDocumentReading(applePage, { images: false });
        await checkNotificationDevicePreferences(applePage, 'webkit');
      } finally { await iphone.close(); }
    }
    await checkNotificationActions(page);
    await checkNotificationDevicePreferences(page, 'chrome');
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
      received.push({ path: request.url, size, vapid: request.headers.authorization?.startsWith('vapid '), topic: request.headers.topic ?? '', urgency: request.headers.urgency });
      if (request.url.startsWith('/ar-gestor-qa-') && (request.headers.topic || request.url.endsWith('-apple-rejected'))) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
          reason: request.headers.topic ? 'BadWebPushTopic' : 'BadWebPushRequest',
          details: 'Informação confidencial do provedor',
        }));
        return;
      }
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
    const today = saoPauloDateKey();
    const env = { ...process.env, DATABASE_URL: url.href, CREDENTIALS_KEY: randomBytes(32).toString('hex'), WEB_PUSH_VAPID_PRIVATE_KEY: '',
      AUTOMATION_SECRET: secret, AR_GESTOR_PUSH_CAPTURE_PORT: String(mockPush.address().port), NEXT_TELEMETRY_DISABLED: '1',
      AR_GESTOR_PUSH_QA_TIME: today + 'T09:00:00-03:00' };
    const migrate = spawnSync(process.execPath, ['scripts/run-migrations.mjs'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    assert.equal(migrate.status, 0, migrate.stderr);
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
    await conn.execute('UPDATE users SET finance_access=1 WHERE id IN (11,12)');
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
    const [licenseTitle] = await conn.execute(
      "INSERT INTO financial_transactions (organization_id,client_id,created_by,type,category,description,amount,transaction_date,status,source,created_at) " +
      "VALUES (11,101,11,'income','Receita de Aplicativos e Licenças','Licença QA',50,?,'planned','finance_app_license',?)",
      [addDaysToDateKey(today, 3), stamp],
    );
    await conn.execute("UPDATE device_app_licenses SET title_id=? WHERE organization_id=11 AND app='App QA 1'", [licenseTitle.insertId]);
    await conn.execute(
      "INSERT INTO financial_transactions (organization_id,created_by,type,category,description,amount,transaction_date,status,source,created_at) " +
      "VALUES (11,11,'expense','Impostos','Imposto QA',75.50,?,'planned','finance_obligation',?)",
      [addDaysToDateKey(today, 5), stamp],
    );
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
    const device = subscription('active');
    const expired = subscription('expired');
    const appleDevice = subscription('member', true);
    for (const [cookie, endpoint] of [[owner, device], [owner, expired], [teammate, appleDevice], [empty, subscription('without-bills')]]) {
      assert.equal((await action(cookie, { action: 'subscribe', subscription: endpoint })).status, 200);
    }
    assert.equal((await action(owner, { action: 'preferences', preferences: { enabled: false } })).status, 409);
    assert.equal((await action(other, { action: 'subscribe', subscription: device })).status, 409);
    assert.equal((await action(other, { action: 'test', endpoint: device.endpoint })).status, 409);
    const activeDevice = await action(owner, { action: 'device', endpoint: device.endpoint });
    assert.equal((await action(other, { action: 'testDevice', id: activeDevice.body.id })).status, 409);
    assert.equal((await action(teammate, { action: 'testDevice', id: activeDevice.body.id })).status, 409);
    assert.equal((await action(owner, { action: 'testDevice', id: activeDevice.body.id })).body.accepted, true);
    assert.ok(received.some(push => push.path.endsWith('-active') && push.urgency === 'high'));
    assert.equal((await action(owner, { action: 'test', endpoint: device.endpoint })).status, 429);

    const runs = await Promise.all([1, 2].map(() => request(jobRoute, { body: {}, cron: true })));
    assert.ok(runs.every(result => result.status === 200), JSON.stringify(runs.map(result => result.body)) + logs);
    assert.equal(runs.reduce((sum, run) => sum + (run.body.created ?? 0), 0), 9, JSON.stringify(runs.map(run => run.body)) + logs);
    assert.equal(runs.reduce((sum, run) => sum + (run.body.accepted ?? 0), 0), 10);
    let afterJob;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      afterJob = await request(jobRoute, { body: {}, cron: true });
      if (afterJob.body.skipped !== 'running') break;
      await delay(100);
    }
    assert.equal(afterJob.body.created, 0, JSON.stringify(afterJob.body));
    assert.ok(received.every(push => push.vapid && push.size > 15));
    const topics = received.filter(push => push.path.endsWith('-active') && push.topic.startsWith('billing-6')).map(push => push.topic);
    assert.equal(topics.length, 5);
    assert.equal(new Set(topics).size, 5);
    const applePushes = received.filter(push => push.path.endsWith('-member'));
    assert.equal(applePushes.length, 5);
    assert.ok(applePushes.every(push => !push.topic));
    const stale = await action(owner, { action: 'device', endpoint: expired.endpoint });
    assert.deepEqual(stale.body, { registered: false, id: null, needsRenewal: true });
    assert.equal((await action(owner, { action: 'subscribe', subscription: expired })).status, 409);
    const diagnostics = await request(notificationRoute + '?view=devices', { cookie: owner });
    assert.equal(diagnostics.body.devices.length, 1);
    assert.ok(diagnostics.body.devices[0].lastContactAt);
    assert.ok(diagnostics.body.devices[0].lastSyncedAt);
    assert.ok(diagnostics.body.devices[0].lastPushAt);
    assert.doesNotMatch(JSON.stringify(diagnostics.body.devices), /endpoint|authSecret/);

    const appleTest = await action(teammate, { action: 'test', endpoint: appleDevice.endpoint });
    assert.deepEqual(appleTest.body, { accepted: true, status: 201 });
    const rejectedApple = subscription('apple-rejected', true);
    assert.equal((await action(empty, { action: 'subscribe', subscription: rejectedApple })).status, 200);
    const rejected = await action(empty, { action: 'test', endpoint: rejectedApple.endpoint });
    assert.equal(rejected.status, 502);
    assert.match(rejected.body.error, /HTTP 400 · BadWebPushRequest/);
    const failedDevice = (await request(notificationRoute + '?view=devices', { cookie: empty }))
      .body.devices.find(item => item.lastPushStatus === 400);
    assert.equal(failedDevice?.lastPushReason, 'BadWebPushRequest');
    assert.ok(failedDevice?.lastPushAt);
    assert.doesNotMatch(JSON.stringify([failedDevice, rejected.body]), /confidencial|endpoint|authSecret/);
    assert.equal((await action(empty, { action: 'unsubscribe', endpoint: rejectedApple.endpoint })).status, 200);

    const readFeed = (cookie, query = '') => request(systemNotificationRoute + '?v=3' + (query ? '&' + query.slice(1) : ''), { cookie });
    const [feed, isolated, sharedCompany] = await Promise.all([readFeed(owner), readFeed(other), readFeed(teammate)]);
    assert.equal(feed.body.unread, 6);
    assert.equal(isolated.body.unread, 2);
    assert.equal(sharedCompany.body.unread, 6);
    assert.equal(feed.body.items.filter(item => item.kind === 'summary').length, 1);
    assert.ok(feed.body.items.some(item => item.title === 'Conta a pagar · Vence em 5 dias' && item.description.includes('Imposto QA')));
    assert.ok(feed.body.items.some(item => item.description.includes(pendingClientName)));
    assert.doesNotMatch(JSON.stringify(feed.body), /Cliente QA 104|App QA 2|AA:00:00/);
    const licenses = await readFeed(owner, '?view=license');
    assert.equal(licenses.body.items.length, 1);
    assert.match(licenses.body.items[0].description, /App QA 1/);
    const mark = { action: 'read', key: licenses.body.items[0].key };
    assert.equal((await request(systemNotificationRoute, { cookie: other, body: mark })).status, 200);
    assert.equal((await request(systemNotificationRoute, { cookie: teammate, body: mark })).status, 200);
    const [receipt] = await conn.query('SELECT organization_id, user_id FROM notification_reads WHERE notification_key=?', [mark.key]);
    assert.deepEqual(receipt.map(row => [row.organization_id, row.user_id]), [[11, 14]]);
    assert.equal((await readFeed(teammate, '?view=count')).body.unread, 5);
    assert.equal((await readFeed(owner, '?view=count')).body.unread, 6);
    const browserChecked = await checkDashboard(origin, owner, password);
    if (browserChecked) {
      assert.equal((await readFeed(owner, '?view=count')).body.unread, 0);
      const confirmation = (await readFeed(teammate, '?view=payment')).body.items;
      assert.equal(confirmation.length, 1);
      assert.match(confirmation[0].description, /Saldo em aberto R\$\s*60,01/);
    }
    const browserPayments = browserChecked ? 1 : 0;

    const readByTeammate = new Date().toISOString();
    for (let days = 1; days <= 26; days++) {
      const billingDay = addDaysToDateKey(today, -days);
      await conn.execute('INSERT INTO billing_push_notifications ' +
        '(organization_id,user_id,billing_day,late,due_today,due_tomorrow,overdue_cents,created_at,read_at) ' +
        'VALUES (11,14,?,0,1,0,0,?,?)', [billingDay, billingDay + 'T12:00:00.000Z', days === 26 ? null : readByTeammate]);
    }
    const older = (await readFeed(teammate, '?page=2')).body;
    assert.deepEqual([older.page, older.pages, older.items.length], [2, 2, 7 + browserPayments]);
    const unreadOnly = (await readFeed(teammate, '?view=unread')).body;
    assert.deepEqual([unreadOnly.unread, unreadOnly.items.length], [6 + browserPayments, 6 + browserPayments]);
    assert.ok(unreadOnly.items.some(item => item.createdAt.startsWith(addDaysToDateKey(today, -26))));
    assert.equal((await request(systemNotificationRoute, { cookie: teammate, body: { action: 'readAll' } })).status, 200);
    assert.equal((await readFeed(teammate, '?view=unread')).body.unread, 0);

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

    const snapshot = async () => (await request('/api/finance/enterprise', { cookie: owner })).body;
    const scan = (changes, bytes = invoiceXml, name = 'nota.xml', cookie = owner) => {
      const form = new FormData();
      const base = {
        mode: 'schedule', category: 'Material QA', requestId: randomUUID(), confirmed: true,
        fields: { kind: 'invoice', direction: 'expense', party: 'Loja QA', taxId: '12345678000190', accessKey: documentKey,
          number: '42', total: '130,00', issueDate: today, dueDate: addDaysToDateKey(today, 10), description: 'Documento QA' },
      };
      const { fields, ...options } = changes;
      form.set('review', JSON.stringify({
        ...base, ...options, fields: { ...base.fields, ...fields }, sha256: createHash('sha256').update(bytes).digest('hex'),
      }));
      form.set('document', new Blob([bytes]), name);
      const upload = new Request(origin + documentRoute, { method: 'PUT', headers: { cookie }, body: form, signal: signal() });
      assert.match(upload.headers.get('content-type') ?? '', /^multipart\/form-data;/);
      return fetch(upload);
    };
    const unconfirmed = await scan({ confirmed: false });
    assert.equal(unconfirmed.status, 400, await unconfirmed.text());
    assert.equal((await scan({ mode: 'postMovement', cashConfirmed: false })).status, 400);
    assert.equal((await scan({}, Buffer.from('not a PDF'), 'nota.pdf')).status, 400);
    assert.equal((await scan({}, invoiceXml, 'nota.xml', teammate)).status, 403);
    const review = { requestId: randomUUID(), createSupplier: true };
    const concurrent = { ...review, requestId: randomUUID() };
    const paired = await Promise.all([scan(review), scan(concurrent)]);
    assert.deepEqual(paired.map(result => result.status).sort((a, b) => a - b), [200, 409], logs);
    assert.equal((await (await scan(paired[0].ok ? review : concurrent)).json()).replayed, true);
    let finance = await snapshot();
    const [planned] = finance.entries.filter(row => row.description === 'Documento QA');
    assert.equal(finance.entries.filter(row => row.description === 'Documento QA').length, 1);
    const attachment = finance.receipts.find(file => file.transactionId === planned.id);
    const metadata = await request(documentRoute + '?receipt=' + attachment.id, { cookie: owner });
    assert.equal(metadata.body.fields.taxId, '12345678000190');
    assert.ok(metadata.body.addedAt);
    const inspection = await request(documentRoute, { cookie: owner, body: {
      fields: metadata.body.fields, sha256: createHash('sha256').update(invoiceXml).digest('hex'),
    } });
    assert.equal(inspection.status, 200);
    assert.equal(inspection.body.matches[0].id, planned.id);
    assert.equal(inspection.body.matches[0].exactFile, true);
    assert.equal(inspection.body.suggestions.supplierId, planned.details.supplierId);
    const linked = await scan({ mode: 'link', targetId: planned.id });
    assert.equal(linked.status, 200, await linked.text());
    assert.equal((await snapshot()).receipts.filter(row => row.transactionId === planned.id).length, 1);
    assert.equal((await request(documentRoute + '?receipt=' + attachment.id, { cookie: other })).status, 404);
    const original = await fetch(origin + '/api/finance/enterprise?receipt=' + attachment.id, { headers: { cookie: owner } });
    assert.match(original.headers.get('content-disposition'), /^attachment/);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), invoiceXml);

    const pdf = samplePdf(['COMPROVANTE PIX', 'Valor: R$ 80,00', 'Beneficiario: Loja QA']);
    const partiallyPaid = await scan({ mode: 'settle', targetId: planned.id, cashConfirmed: true,
      fields: { kind: 'pix', accessKey: '', number: '', total: '80,00', movementDate: today, method: 'PIX' },
    }, pdf, 'pagamento.pdf');
    assert.equal(partiallyPaid.status, 200, await partiallyPaid.text());
    finance = await snapshot();
    const payment = finance.entries.find(row => row.details?.obligationId === planned.id);
    assert.equal(payment.amount, 80);
    assert.equal(payment.details.principalCents, 8000);
    const proof = finance.receipts.find(file => file.transactionId === payment.id);
    const receiptPdf = samplePdf(['COMPROVANTE DE RECEBIMENTO QA', 'Valor: R$ 22,00']);
    const receivedPayment = await scan({ mode: 'postMovement', cashConfirmed: true, category: 'Serviço QA',
      fields: { direction: 'income', kind: 'receipt', accessKey: '', number: '', total: '22,00', movementDate: today, description: 'Recebimento digitalizado QA' },
    }, receiptPdf, 'recebimento.pdf');
    assert.equal(receivedPayment.status, 200, await receivedPayment.text());
    const replaced = await scan({ mode: 'link', targetId: payment.id, receiptId: proof.id,
      fields: { kind: 'pix', accessKey: '', number: '', total: '80,00', movementDate: today },
    }, samplePdf(['COMPROVANTE SUBSTITUTO', 'Valor: R$ 80,00']), 'substituto.pdf');
    assert.equal(replaced.status, 200, await replaced.text());
    const deleteProof = cookie => fetch(origin + documentRoute + '?receipt=' + proof.id, {
      method: 'DELETE', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmed: true, reason: 'Comprovante descartável da validação', requestId: randomUUID() }),
    });
    assert.equal((await deleteProof(teammate)).status, 403);
    assert.equal((await deleteProof(owner)).status, 200);
    finance = await snapshot();
    assert.ok(finance.entries.some(row => row.id === payment.id && row.amount === 80));
    assert.ok(finance.history.some(row => row.target === payment.id && row.action === 'document_delete'));
    assert.ok(finance.entries.some(row => row.description === 'Recebimento digitalizado QA' && row.amount === 22));
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const assertions = (await readFeed(teammate, '?view=payment')).body.items;
      if (assertions.some(item => item.description.includes('22,00'))) break;
      if (attempt === 11) assert.fail('O recebimento não foi notificado após o processamento agendado.\n' + logs);
      // Consecutive payments can share the delivery lock. Exercise the cron fallback
      // when the post-response callback leaves the second payment queued.
      if (attempt >= 3) assert.equal((await request(jobRoute, { body: {}, cron: true })).status, 200, logs);
      await delay(350);
    }

    // Verify the real correction endpoint reaches the Apple Web Push transport
    // and the bell without treating the reversal as another confirmed payment.
    const correctionDevice = subscription('correction', true);
    assert.equal((await action(owner, { action: 'subscribe', subscription: correctionDevice })).status, 200);
    const dueDate = addDaysToDateKey(today, -10);
    const name = 'Cliente QA de estorno';
    const data = body => request('/api/data', { cookie: owner, body });
    const registered = await data({ action: 'createClient', name, amount: '30', dueDate, registration: { requestId: randomUUID() } });
    assert.equal(registered.status, 200, JSON.stringify(registered.body));
    const clientId = registered.body.id;
    assert.equal((await data({ action: 'setClientBlock', id: clientId, blockStatus: 'permanently_blocked' })).status, 200);
    await conn.execute("INSERT INTO audit_logs (user_id,organization_id,action,entity_type,details,created_at) VALUES (11,11,'create_note','note','Registro antigo',?)",
      [addDaysToDateKey(today, -1) + 'T12:00:00.000Z']);
    assert.equal((await data({ action: 'createNote', title: 'Nota QA', content: 'Texto privado da nota' })).status, 200);

    const subscriptionRequest = body => request('/api/clients/subscription', { cookie: owner, body: { clientId, ...body } });
    const preview = async action => {
      const result = await subscriptionRequest({ action, stage: 'preview', expectedDueDate: dueDate });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    };
    const renew = await preview('renew');
    const paid = await subscriptionRequest({ action: 'renew', stage: 'commit', expectedDueDate: dueDate,
      requestId: randomUUID(), previewToken: renew.token });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const waitForNotice = async (filter, find) => {
      for (let attempt = 0; attempt < 15; attempt += 1) {
        const feed = await readFeed(owner, '?view=' + filter);
        assert.equal(feed.status, 200, JSON.stringify(feed.body));
        const item = feed.body.items.find(find);
        if (item) return item;
        if (attempt >= 3) assert.equal((await request(jobRoute, { body: {}, cron: true })).status, 200, logs);
        await delay(250);
      }
      assert.fail('Notificação operacional ausente\n' + logs);
    };
    const paidNotice = await waitForNotice('payment', item => item.description.includes(name));
    assert.equal(paidNotice.title, 'Pagamento recebido');
    const correction = await preview('reverse');
    const reverse = {
      action: 'reverse', stage: 'commit', eventId: correction.eventId, reason: 'Motivo privado do estorno',
      requestId: randomUUID(), previewToken: correction.token,
    };
    const corrected = await Promise.all([subscriptionRequest(reverse), subscriptionRequest(reverse)]);
    assert.deepEqual(corrected.map(result => result.status), [200, 200], JSON.stringify(corrected));
    assert.equal(corrected.filter(result => result.body.repeated === false).length, 1);
    const notice = await waitForNotice('activity', item => item.title === 'Pagamento estornado');
    assert.deepEqual(notice.destination, { page: 'client', clientId });
    assert.match(notice.description, /Cliente QA de estorno · R\$\s*30,00/);
    assert.equal(notice.readAt, null);
    let delivery;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      [delivery] = await conn.execute(
        'SELECT d.state, d.attempts, s.user_id, s.endpoint FROM operational_push_deliveries d ' +
        'JOIN billing_push_subscriptions s ON s.id=d.subscription_id WHERE d.notification_id=?',
        [Number(notice.key.slice(3))],
      );
      if (delivery.some(row => row.state === 'accepted')) break;
      assert.equal((await request(jobRoute, { body: {}, cron: true })).status, 200, logs);
      await delay(250);
    }
    assert.deepEqual(delivery.map(row => [row.state, row.attempts, row.user_id, row.endpoint]),
      [['accepted', 1, 11, correctionDevice.endpoint]]);
    assert.ok(received.some(push => push.path.endsWith('-correction') && push.vapid && push.size > 15 && push.topic === ''));

    const activities = (await readFeed(owner, '?view=activity')).body.items;
    assert.equal(activities.filter(item => item.title === 'Pagamento estornado').length, 1);
    assert.equal(activities.filter(item => item.title === 'Nota registrada').length, 1);
    assert.ok(activities.some(item => item.title === 'Acesso do cliente atualizado' && item.description === name));
    assert.ok(activities.some(item => item.title === 'Conta agendada por documento'));
    assert.doesNotMatch(JSON.stringify(activities), /Estorno financeiro registrado|Assinatura renovada|Baixa registrada por documento|Texto privado|Motivo privado/);
    assert.equal((await readFeed(owner, '?view=payment')).body.items.filter(item => item.description.includes(name)).length, 1);
    const [memberFeed, otherFeed] = await Promise.all([readFeed(teammate, '?view=activity'), readFeed(other, '?view=activity')]);
    assert.ok(memberFeed.body.items.some(item => item.title === 'Acesso do cliente atualizado' && item.description === name));
    assert.ok(memberFeed.body.items.every(item => !['Pagamento estornado', 'Conta agendada por documento'].includes(item.title)));
    assert.equal(otherFeed.body.items.length, 0);
    for (const cookie of [teammate, other, owner]) {
      assert.equal((await request(systemNotificationRoute, { cookie, body: { action: 'read', key: notice.key } })).status, 200);
    }
    const [readActivity] = await conn.execute('SELECT user_id FROM notification_reads WHERE notification_key=?', [notice.key]);
    assert.deepEqual(readActivity.map(row => row.user_id), [11]);
    assert.ok((await readFeed(owner, '?view=activity')).body.items.find(item => item.key === notice.key)?.readAt);
    const legacy = (await request(systemNotificationRoute + '?v=2&view=activity', { cookie: owner })).body.items;
    assert.equal(legacy.find(item => item.key === notice.key)?.kind, 'billing');
  } finally {
    if (app?.exitCode === null) { app.kill(); await once(app, 'exit').catch(() => undefined); }
    mockPush.closeAllConnections();
    await new Promise(resolve => mockPush.close(resolve));
    await conn?.end();
    if (created) await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});
