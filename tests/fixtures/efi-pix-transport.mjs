import https from 'node:https';
import { readFileSync } from 'node:fs';

const request = https.request;
https.request = function (options, ...rest) {
  if (options.hostname === 'pix-h.api.efipay.com.br') {
    return request.call(this, {
      ...options, hostname: '127.0.0.1', port: Number(process.env.AR_GESTOR_PIX_QA_BANK_PORT),
      servername: 'pix-h.api.efipay.com.br', ca: readFileSync(process.env.AR_GESTOR_PIX_QA_BANK_CA),
    }, ...rest);
  }
  if (options.hostname === 'pix.api.efipay.com.br') throw new Error('A validação Pix deve usar homologação.');
  return request.call(this, options, ...rest);
};
