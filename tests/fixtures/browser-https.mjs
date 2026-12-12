import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as proxyRequest } from 'node:http';
import { createServer } from 'node:https';

export async function serveBrowserOverHttps(origin) {
  const key = process.env.AR_GESTOR_PUSH_TLS_KEY;
  const cert = process.env.AR_GESTOR_PUSH_TLS_CERT;
  assert.ok(key && cert, 'Forneça chave e certificado descartáveis para os testes no navegador.');
  const proxy = createServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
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
