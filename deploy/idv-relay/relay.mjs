// Relay neutro para los proveedores de verificación de identidad (Verificamex, Veriff).
//
// Vive en un dominio que NO es el de la empresa (uno propio aparte o un *.vercel.app) para que los proveedores nunca
// vean ese dominio: ni en llamadas salientes, ni en la URL del webhook, ni en la página de regreso.
//
//   POST /out/:provider   salida BFF → proveedor. Autorizado con `Authorization: Bearer RELAY_TOKEN`. Solo reenvía a
//                         los hosts de RELAY_ALLOW_<PROVIDER>; quita Origin, Referer, cookies y cabeceras de proxy.
//   POST /in/veriff       webhook de decisión de Veriff → BFF (RELAY_INBOUND_TARGET). Reenvía el cuerpo CRUDO con
//                         `x-auth-client` y `x-hmac-signature`: la firma la verifica el BFF, no el relay.
//   GET  /listo           página de regreso (callback de Veriff en modo hosted): "puedes cerrar esta pestaña".
//
// Sin dependencias: usa Request/Response/fetch de Node 20+ (y del runtime de Vercel).

import { timingSafeEqual } from 'node:crypto';

const PROVIDERS = new Set(['veriff', 'verificamex']);
/** Cabeceras que nunca salen hacia el proveedor. */
// `authorization` de la petición descrita sí pasa: es la llave del proveedor (Bearer de Verificamex). La del relay viaja
// en la cabecera propia de la petición al relay, no aquí.
const STRIP_OUT = new Set(['host', 'origin', 'referer', 'cookie', 'forwarded', 'via', 'x-real-ip', 'content-length', 'connection']);
/** Cabeceras de la respuesta del proveedor que se devuelven al BFF. */
const KEEP_BACK = ['content-type', 'x-hmac-signature', 'vrf-hmac-signature', 'x-auth-client', 'vrf-auth-client', 'vrf-integration-id'];

const env = (name) => (process.env[name] ?? '').trim();

function forbidden() {
  const raw = env('RELAY_FORBIDDEN_DOMAINS') || 'seguridata';
  return raw === '-' ? [] : raw.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
}

function hasForbidden(text) {
  const lower = text.toLowerCase();
  return forbidden().some((d) => lower.includes(d));
}

function allowedHosts(provider) {
  return env(`RELAY_ALLOW_${provider.toUpperCase()}`)
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function tokenOk(header) {
  const expected = env('RELAY_TOKEN');
  if (expected.length < 32) return false;
  const got = (header ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const plain = (status, text) =>
  new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' } });

/** Ruta: de la query (rewrites de Vercel) o del path (servidor propio). */
export function routeOf(url) {
  const u = new URL(url);
  const route = u.searchParams.get('route');
  if (route) return { route, provider: u.searchParams.get('provider') ?? '' };
  const m = u.pathname.match(/^\/(out|in)\/([a-z]+)\/?$/);
  if (m) return { route: m[1], provider: m[2] };
  if (/^\/listo\/?$/.test(u.pathname)) return { route: 'listo', provider: '' };
  return { route: '', provider: '' };
}

async function outbound(request, provider) {
  if (!tokenOk(request.headers.get('authorization'))) return plain(401, 'no autorizado');
  if (!PROVIDERS.has(provider)) return plain(404, 'proveedor desconocido');
  let target;
  try {
    target = new URL(request.headers.get('x-relay-url') ?? '');
  } catch {
    return plain(400, 'destino no válido');
  }
  if (target.protocol !== 'https:' || !allowedHosts(provider).includes(target.host.toLowerCase())) {
    return plain(403, 'destino no permitido');
  }
  const method = (request.headers.get('x-relay-method') ?? 'GET').toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) return plain(400, 'método no permitido');
  let headers = {};
  try {
    headers = JSON.parse(Buffer.from(request.headers.get('x-relay-headers') ?? '', 'base64').toString('utf8') || '{}');
  } catch {
    return plain(400, 'cabeceras no válidas');
  }
  const out = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (STRIP_OUT.has(key) || key.startsWith('x-forwarded-') || key.startsWith('x-relay-') || key.startsWith('x-vercel-')) continue;
    out.set(key, String(v));
  }
  const body = method === 'GET' || method === 'DELETE' ? undefined : new Uint8Array(await request.arrayBuffer());
  // Defensa en profundidad: el BFF ya lo revisa, el relay también.
  const sample = `${target}\n${[...out.entries()].map(([k, v]) => `${k}: ${v}`).join('\n')}\n${body ? Buffer.from(body).toString('latin1') : ''}`;
  if (hasForbidden(sample)) return plain(422, 'la petición menciona un dominio prohibido');

  const res = await fetch(target, { method, headers: out, body, redirect: 'manual', referrerPolicy: 'no-referrer' });
  const back = new Headers({ 'cache-control': 'no-store' });
  for (const k of KEEP_BACK) {
    const v = res.headers.get(k);
    if (v) back.set(k, v);
  }
  return new Response(await res.arrayBuffer(), { status: res.status, headers: back });
}

async function inbound(request, provider) {
  if (provider !== 'veriff') return plain(404, 'no encontrado');
  const target = env('RELAY_INBOUND_TARGET').replace(/\/$/, '');
  if (!/^https?:\/\//.test(target)) return plain(503, 'relay sin destino');
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > 1024 * 1024) return plain(413, 'demasiado grande');
  const headers = { 'content-type': request.headers.get('content-type') ?? 'application/json' };
  for (const k of ['x-auth-client', 'x-hmac-signature']) {
    const v = request.headers.get(k);
    if (v) headers[k] = v;
  }
  const secret = env('RELAY_INBOUND_SECRET');
  if (secret) headers['x-relay-secret'] = secret;
  const res = await fetch(`${target}/idv-hooks/veriff`, { method: 'POST', headers, body: raw, redirect: 'manual' });
  // Al proveedor solo le llega el código: nada del cuerpo ni de las cabeceras del BFF.
  return plain(res.status === 200 ? 200 : res.status === 403 ? 403 : 502, res.status === 200 ? 'ok' : 'error');
}

function listo() {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Listo</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7f9;color:#1f2933}main{text-align:center;padding:2rem}h1{font-size:1.4rem;margin:0 0 .5rem}</style></head><body><main><h1>Verificación enviada</h1><p>Ya puedes cerrar esta pestaña y volver a la anterior.</p></main></body></html>`;
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' } });
}

/** Punto de entrada único (Vercel y servidor propio). */
export async function handle(request) {
  const { route, provider } = routeOf(request.url);
  try {
    if (route === 'out' && request.method === 'POST') return await outbound(request, provider);
    if (route === 'in' && request.method === 'POST') return await inbound(request, provider);
    if (route === 'listo' && request.method === 'GET') return listo();
    return plain(404, 'no encontrado');
  } catch (e) {
    console.error('relay:', e instanceof Error ? e.message : e);
    return plain(502, 'error del relay');
  }
}
