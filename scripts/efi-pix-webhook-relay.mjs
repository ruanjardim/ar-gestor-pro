import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';

const bodyLimit = 65_536;
const [certificate, key, ca] = await Promise.all([
  readFile(process.env.EFI_PIX_RELAY_TLS_CERT_PATH),
  readFile(process.env.EFI_PIX_RELAY_TLS_KEY_PATH),
  readFile(process.env.EFI_PIX_RELAY_CA_PATH),
]);
const target = new URL(process.env.EFI_PIX_RELAY_TARGET);
const secret = process.env.EFI_PIX_WEBHOOK_SECRET || '';
const port = Number(process.env.EFI_PIX_RELAY_PORT || '443');
if (target.protocol !== 'https:' || target.pathname !== '/api/finance/pix/webhook'
  || target.username || target.password || target.search || target.hash || !/^[a-f0-9]{64}$/i.test(secret)
  || !Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Configuração do relay Pix inválida.');

const server = createServer({
  cert: certificate, key, ca, minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: true,
  requestTimeout: 15_000, headersTimeout: 10_000,
}, async (request, response) => {
  if (!request.socket.authorized) { response.writeHead(403).end(); return; }
  if (request.method !== 'POST' || !['/efi', '/efi/pix'].includes(request.url)) { response.writeHead(404).end(); return; }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      size += chunk.length;
      if (size > bodyLimit) { response.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks, size);
    const event = size ? JSON.parse(body.toString('utf8')) : {};
    if (!Array.isArray(event?.pix)) {
      response.writeHead(request.url === '/efi' || event?.evento === 'teste_webhook' ? 200 : 400).end();
      return;
    }
    const at = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', Buffer.from(secret, 'hex')).update(at + '.').update(body).digest('hex');
    const forwarded = await fetch(target, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { 'content-type': 'application/json', 'x-ar-efi-time': at, 'x-ar-efi-signature': signature },
    });
    await forwarded.body?.cancel();
    response.writeHead(forwarded.ok ? 200 : 503).end();
  } catch (error) { response.writeHead(error instanceof SyntaxError ? 400 : 503).end(); }
});
server.listen(port, process.env.EFI_PIX_RELAY_BIND || '0.0.0.0');
