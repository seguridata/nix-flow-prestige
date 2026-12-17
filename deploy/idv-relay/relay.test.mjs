import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle, routeOf } from './relay.mjs';

const TOKEN = 'x'.repeat(40);
let calls;

beforeEach(() => {
  process.env.RELAY_TOKEN = TOKEN;
  process.env.RELAY_ALLOW_VERIFF = 'api.veriff.example';
  process.env.RELAY_INBOUND_TARGET = 'https://bff.example';
  process.env.RELAY_INBOUND_SECRET = 's3cret';
  delete process.env.RELAY_FORBIDDEN_DOMAINS;
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json', 'x-hmac-signature': 'abc', 'set-cookie': 'no' } });
  };
});

const out = (headers, body = '{"a":1}', provider = 'veriff') =>
  new Request(`https://relay.example/api/relay?route=out&provider=${provider}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      'x-relay-url': 'https://api.veriff.example/v1/sessions',
      'x-relay-method': 'POST',
      'x-relay-headers': Buffer.from(JSON.stringify(headers)).toString('base64'),
    },
    body,
  });

test('rutas por query (Vercel) y por path (servidor propio)', () => {
  assert.deepEqual(routeOf('https://r/api/relay?route=out&provider=veriff'), { route: 'out', provider: 'veriff' });
  assert.deepEqual(routeOf('http://r/in/veriff'), { route: 'in', provider: 'veriff' });
  assert.deepEqual(routeOf('http://r/listo'), { route: 'listo', provider: '' });
});

test('salida: reenvía solo cabeceras permitidas y devuelve la firma de la respuesta', async () => {
  const res = await handle(out({ 'content-type': 'application/json', 'x-auth-client': 'k', origin: 'https://evil', referer: 'https://x', cookie: 'c' }));
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('x-hmac-signature'), 'abc');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.veriff.example/v1/sessions');
  const sent = calls[0].init.headers;
  assert.equal(sent.get('x-auth-client'), 'k');
  assert.equal(sent.get('origin'), null);
  assert.equal(sent.get('referer'), null);
  assert.equal(sent.get('cookie'), null);
});

test('salida: sin token, host fuera de lista o dominio prohibido no llega al proveedor', async () => {
  const noAuth = out({});
  noAuth.headers.set('authorization', 'Bearer otro');
  assert.equal((await handle(noAuth)).status, 401);
  process.env.RELAY_ALLOW_VERIFF = 'otro.example';
  assert.equal((await handle(out({}))).status, 403);
  process.env.RELAY_ALLOW_VERIFF = 'api.veriff.example';
  assert.equal((await handle(out({}, '{"email":"a@seguridata.com"}'))).status, 422);
  assert.equal(calls.length, 0);
});

test('entrada: el webhook llega crudo al BFF con firma y secreto del relay', async () => {
  const raw = '{"verification":{"id":"s1"}}';
  const res = await handle(
    new Request('https://relay.example/api/relay?route=in&provider=veriff', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-client': 'k', 'x-hmac-signature': 'f' },
      body: raw,
    }),
  );
  assert.equal(calls[0].url, 'https://bff.example/idv-hooks/veriff');
  assert.equal(Buffer.from(calls[0].init.body).toString(), raw);
  assert.equal(calls[0].init.headers['x-hmac-signature'], 'f');
  assert.equal(calls[0].init.headers['x-relay-secret'], 's3cret');
  assert.equal(res.status, 502); // el BFF simulado respondió 201: el relay solo da 200 con un 200
});

test('página de regreso sin Referer', async () => {
  const res = await handle(new Request('https://relay.example/listo'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});
