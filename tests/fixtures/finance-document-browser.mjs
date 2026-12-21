import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const barcode = '00196169300000136751234567890123456789012345';
const digitableLine = '00191234546789012345767890123457616930000013675';
const key = '35261212345678000195550010000000421000000001';
const supplier = 'Oficina Horizonte Ltda';
const taxId = '12345678000195';
const cnpj = '12.345.678/0001-95';
const xml = '<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe' + key + '">' +
  '<ide><nNF>42</nNF><mod>55</mod><natOp>Compra de materiais</natOp><dhEmi>2026-12-04T10:20:00-03:00</dhEmi></ide>' +
  '<emit><CNPJ>' + taxId + '</CNPJ><xNome>' + supplier + '</xNome></emit><dest><CNPJ>31987654000145</CNPJ></dest>' +
  '<total><ICMSTot><vNF>245.70</vNF></ICMSTot></total><cobr>' +
  '<dup><nDup>001</nDup><dVenc>2027-01-04</dVenc><vDup>100.00</vDup></dup>' +
  '<dup><nDup>002</nDup><dVenc>2027-02-15</dVenc><vDup>145.70</vDup></dup>' +
  '</cobr></infNFe></NFe>';

function itf(code) {
  const digits = ['NNWWN', 'WNNNW', 'NWNNW', 'WWNNN', 'NNWNW', 'WNWNN', 'NWWNN', 'NNNWW', 'WNNWN', 'NWNWN'];
  const runs = [1, 1, 1, 1];
  for (let index = 0; index < code.length; index += 2) {
    const left = digits[Number(code[index])];
    const right = digits[Number(code[index + 1])];
    for (let stripe = 0; stripe < 5; stripe += 1) runs.push(left[stripe] === 'W' ? 3 : 1, right[stripe] === 'W' ? 3 : 1);
  }
  runs.push(3, 1, 1);
  let x = 15;
  const bars = runs.map((width, index) => {
    const start = x;
    x += width;
    return index % 2 === 0 ? '<rect x="' + start + '" width="' + width + '" height="55"/>' : '';
  });
  return '<svg width="750" height="104" viewBox="0 0 ' + (x + 16) + ' 55" xmlns="http://www.w3.org/2000/svg">' + bars.join('') + '</svg>';
}

const rules = 'body{font:19px Arial,sans-serif;color:#181818;background:#fff;margin:0}.paper{width:820px;margin:15px auto;padding:22px;background:#fff}' +
  'h1,h2,p{margin:0 0 13px}h1{font-size:29px}h2{margin-top:15px;font-size:20px}' +
  'table{width:100%;border-collapse:collapse;margin-bottom:12px}th,td{text-align:left;padding:8px 12px;border:1px solid #777}' +
  'th{font-size:16px;font-weight:600}footer{font-size:14px;margin-top:14px}svg{display:block;margin-top:15px}';
const notice = '<footer>AMOSTRA FICTÍCIA PARA TESTE DE LEITURA. NÃO PAGAR. SEM VALIDADE FISCAL.</footer>';
const header = (title, body, extra = '') => '<!doctype html><meta charset="utf-8"><style>' + rules + extra +
  '</style><article class="paper"><h1>' + title + '</h1>' + body + notice + '</article>';
const boleto = includeLine => header('BANCO DE TESTE · BOLETO BANCÁRIO', (includeLine
  ? '<p>Linha digitável: 00191.23454 67890.123457 67890.123457 6 16930000013675</p>' : '') +
  '<table><tr><th>Beneficiário</th><th>CNPJ</th><th>Vencimento</th></tr><tr><td>' + supplier + '</td><td>' + cnpj +
  '</td><td>16/01/2027</td></tr></table><table><tr><th>Data do documento</th><th>Valor do documento</th><th>Número do documento</th></tr>' +
  '<tr><td>04/12/2026</td><td>R$ 136,75</td><td>BO-008</td></tr></table>' +
  '<table><tr><th>Pagador</th><th>CNPJ</th></tr><tr><td>Comércio Fictício Ltda</td><td>31.987.654/0001-45</td></tr></table>' + itf(barcode));
const danfe = header('DANFE · NOTA FISCAL ELETRÔNICA', '<p>Documento auxiliar da nota fiscal eletrônica</p>' +
  '<table><tr><th>Emitente</th><th>CNPJ</th></tr><tr><td>' + supplier + '</td><td>' + cnpj + '</td></tr></table>' +
  '<table><tr><th>Destinatário</th><th>CNPJ</th></tr><tr><td>Comércio Fictício Ltda</td><td>31.987.654/0001-45</td></tr></table>' +
  '<table><tr><th>Data da emissão</th><th>Número da nota</th><th>Valor total da nota</th></tr><tr><td>04/12/2026</td><td>42</td><td>R$ 245,70</td></tr></table>' +
  '<h2>FATURA / DUPLICATAS</h2><table><tr><th>Número</th><th>Vencimento</th><th>Valor</th></tr>' +
  '<tr><td>001</td><td>04/01/2027</td><td>R$ 100,00</td></tr><tr><td>002</td><td>15/02/2027</td><td>R$ 145,70</td></tr></table>',
  'body{background:#b9c0c5}.paper{transform:rotate(.45deg);box-shadow:4px 9px 24px #666}');

export async function checkFinanceDocumentBrowser(browser, browserOrigin, ownerCookie) {
  const generator = await browser.newPage({ viewport: { width: 975, height: 780 } });
  let digital, scanned, picture;
  try {
    await generator.setContent(boleto(true));
    digital = await generator.pdf({ format: 'A4' });
    await generator.setContent(boleto(false));
    const raster = await generator.locator('.paper').screenshot({ type: 'jpeg', quality: 80 });
    await generator.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0}img{width:100%}</style><img src="data:image/jpeg;base64,' +
      raster.toString('base64') + '"><footer>Arquivo digitalizado pelo setor de testes internos. Registrado apenas para validação do sistema.</footer>');
    scanned = await generator.pdf({ format: 'A4' });
    await generator.setContent(danfe);
    picture = await generator.screenshot({ type: 'jpeg', quality: 84 });
  } finally { await generator.close(); }
  if (process.env.AR_GESTOR_DOCUMENT_SAMPLES) {
    const folder = process.env.AR_GESTOR_DOCUMENT_SAMPLES;
    await Promise.all([['boleto-digital.pdf', digital], ['boleto-digitalizado.pdf', scanned],
      ['foto-danfe.jpg', picture], ['nota-parcelada.xml', xml]].map(([name, content]) => writeFile(join(folder, name), content)));
  }

  async function checkDevice(device, samples) {
    const context = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    try {
      await context.addCookies([{ name: 'ar_session', value: ownerCookie.slice('ar_session='.length), url: browserOrigin, httpOnly: true, secure: true }]);
      const page = await context.newPage();
      const methods = [];
      const ocrRequests = [];
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.includes('/api/finance/documents')) methods.push(request.method());
        if (url.pathname.includes('/document-tools/')) ocrRequests.push([url.origin, url.pathname]);
      });
      await page.goto(browserOrigin + '/dashboard?financeiro=payable');
      for (const sample of samples) {
        await page.getByRole('button', { name: 'Digitalizar documento', exact: true }).click({ timeout: 15_000 });
        const dialog = page.getByRole('dialog', { name: 'Digitalizar documento' });
        if (sample.action === 'Tirar foto') {
          assert.equal(await dialog.locator('input[capture]').getAttribute('capture'), 'environment');
        }
        const open = page.waitForEvent('filechooser');
        await dialog.getByRole('button', { name: sample.action, exact: true }).click();
        const picker = await open;
        await picker.setFiles(sample.file);
        const party = dialog.getByLabel('Fornecedor ou beneficiário', { exact: true });
        await party.waitFor({ timeout: 65_000 });
        const actual = {
          supplier: await party.inputValue(),
          taxId: await dialog.getByLabel('CPF ou CNPJ', { exact: true }).inputValue(),
          issue: await dialog.getByLabel('Data de emissão', { exact: true }).inputValue(),
          total: await dialog.getByLabel('Valor total (R$)', { exact: true }).inputValue(),
          due: await dialog.getByLabel('Vencimento', { exact: true }).inputValue(),
        };
        assert.deepEqual(actual, { supplier, taxId, issue: '2026-12-04', total: sample.total, due: sample.due }, sample.file.name);
        if (sample.boleto) {
          assert.equal(await dialog.getByLabel('Linha digitável', { exact: true }).inputValue(), digitableLine, sample.file.name);
          assert.equal(await dialog.getByLabel('Código de barras', { exact: true }).inputValue(), barcode, sample.file.name);
        }
        if (sample.installments) {
          const parts = dialog.getByRole('region', { name: 'Parcelas identificadas' });
          assert.equal(await parts.getByRole('listitem').count(), 2);
          await parts.getByRole('button', { name: 'Usar parcela 002' }).click();
          assert.equal(await dialog.getByLabel('Vencimento', { exact: true }).inputValue(), '2027-02-15');
          assert.equal(await dialog.getByLabel('Valor total (R$)', { exact: true }).inputValue(), '145,70');
        }
        assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
      }
      assert.ok(methods.includes('POST'));
      assert.ok(methods.every(method => method === 'POST'));
      assert.ok(ocrRequests.every(([origin, path]) => origin === browserOrigin && path.startsWith('/document-tools/v2/')));
      return ocrRequests.map(([, path]) => path);
    } finally { await context.close(); }
  }
  const digitalPdf = { file: { name: 'boleto-digital.pdf', mimeType: 'application/pdf', buffer: digital },
    action: 'Importar PDF', total: '136,75', due: '2027-01-16', boleto: true };
  const scannedPdf = { ...digitalPdf, file: { ...digitalPdf.file, name: 'boleto-digitalizado.pdf', buffer: scanned } };
  const photo = { file: { name: 'foto-danfe.jpg', mimeType: 'image/jpeg', buffer: picture },
    action: 'Tirar foto', total: '245,70', due: '', installments: true };
  const invoiceXml = { ...photo, action: 'Importar XML de NF-e',
    file: { name: 'nota-parcelada.xml', mimeType: 'application/xml', buffer: Buffer.from(xml) } };
  const desktop = await checkDevice({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' }, [digitalPdf, invoiceXml]);
  const mobile = await checkDevice({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' },
    [scannedPdf, photo, { ...photo, action: 'Galeria de imagens' }, invoiceXml]);
  assert.ok(desktop.some(path => path.includes('/pdf/')));
  assert.ok(mobile.some(path => path.includes('/ocr/')));
  const realPhoto = process.env.AR_GESTOR_TELMAX_PHOTO;
  if (realPhoto) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
    try {
      await context.addCookies([{ name: 'ar_session', value: ownerCookie.slice('ar_session='.length), url: browserOrigin, httpOnly: true, secure: true }]);
      const page = await context.newPage();
      await page.goto(browserOrigin + '/dashboard?financeiro=documents');
      await page.getByRole('button', { name: 'Digitalizar documento', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Digitalizar documento' });
      const open = page.waitForEvent('filechooser');
      await dialog.getByRole('button', { name: 'Galeria de imagens' }).click();
      const picker = await open;
      const started = Date.now();
      await picker.setFiles(realPhoto);
      const read = async label => dialog.getByLabel(label, { exact: true }).inputValue({ timeout: 90_000 });
      await dialog.getByLabel('Fornecedor ou beneficiário', { exact: true }).waitFor({ timeout: 90_000 });
      const elapsedMs = Date.now() - started;
      await dialog.getByText('Identificação fiscal', { exact: true }).click();
      await dialog.getByText('Totais e tributos', { exact: true }).click();
      const valueIfPresent = async label => await dialog.getByLabel(label, { exact: true }).count() ? read(label) : '';
      const actual = {
        supplier: await read('Fornecedor ou beneficiário'), taxId: await read('CPF ou CNPJ'),
        number: await read('Número do documento'), series: await read('Série'), issueDate: await read('Data de emissão'),
        total: await read('Valor total (R$)'), freight: await read('Frete'), icms: await read('ICMS'),
        key: await read('Chave de acesso da nota fiscal'), protocol: await read('Protocolo de autorização'),
        code: await valueIfPresent('Código do item 1'), product: await valueIfPresent('Produto ou serviço do item 1'),
        quantity: await valueIfPresent('Quantidade do item 1'), unit: await valueIfPresent('Valor unitário do item 1'),
      };
      const expected = {
        supplier: 'TELMAX SECURITY E TELEFONIA LTDA', taxId: '13223031000587', number: '57019', series: '1',
        issueDate: '2026-09-24', total: '89,25', freight: '0,00', icms: '17,85',
        key: '33260913223031000587550010000570191239958290', protocol: '233260456239029',
        code: '3209', product: 'SENSOR ATIVO', quantity: '1', unit: '89,25',
      };
      const passing = Object.keys(expected).filter(key => key === 'product'
        ? actual.product.toUpperCase().includes(expected.product) : actual[key] === expected[key]);
      if (process.env.AR_GESTOR_DOCUMENT_SAMPLES) await writeFile(join(process.env.AR_GESTOR_DOCUMENT_SAMPLES, 'telmax-validacao.json'),
        JSON.stringify({ elapsedMs, expected, actual, matchedFields: passing, totalFields: Object.keys(expected).length, savedToFinance: false }, null, 2) + '\n');
      assert.equal(passing.length, Object.keys(expected).length, 'Telmax: campos não confirmados ' + Object.keys(expected).filter(key => !passing.includes(key)).join(', '));
    } finally { await context.close(); }
  }
}
