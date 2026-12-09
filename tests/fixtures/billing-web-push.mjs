import http from 'node:http';
import https from 'node:https';

const request = https.request;
https.request = function (...args) {
  const [options, callback] = args;
  if (options.hostname === 'fcm.googleapis.com' && options.path?.startsWith('/fcm/send/ar-gestor-qa-')) {
    return http.request({
      hostname: '127.0.0.1', port: process.env.AR_GESTOR_PUSH_CAPTURE_PORT,
      method: options.method, headers: options.headers, path: options.path,
    }, callback);
  }
  return request.call(this, ...args);
};
