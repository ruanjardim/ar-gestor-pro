import http from 'node:http';
import https from 'node:https';

if (process.env.AR_GESTOR_PUSH_QA_TIME) {
  const offset = Date.parse(process.env.AR_GESTOR_PUSH_QA_TIME) - Date.now();
  const SystemDate = Date;
  function TestDate(...args) {
    const value = new SystemDate(...(args.length ? args : [SystemDate.now() + offset]));
    return new.target ? value : value.toString();
  }
  TestDate.prototype = SystemDate.prototype;
  TestDate.now = () => SystemDate.now() + offset;
  TestDate.parse = SystemDate.parse;
  TestDate.UTC = SystemDate.UTC;
  globalThis.Date = TestDate;
}

const request = https.request;
https.request = function (...args) {
  const [options, callback] = args;
  const fcm = options.hostname === 'fcm.googleapis.com' && options.path?.startsWith('/fcm/send/ar-gestor-qa-');
  const apple = options.hostname === 'web.push.apple.com' && options.path?.startsWith('/ar-gestor-qa-');
  if (fcm || apple) {
    return http.request({
      hostname: '127.0.0.1', port: process.env.AR_GESTOR_PUSH_CAPTURE_PORT,
      method: options.method, headers: options.headers, path: options.path,
    }, callback);
  }
  return request.call(this, ...args);
};
