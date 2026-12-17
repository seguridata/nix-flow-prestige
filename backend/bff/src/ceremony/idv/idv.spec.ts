// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertNeutral, findForbidden, sendOutbound, type FetchLike } from './outbound';
import { VeriffClient, decisionFromPayload, hmacMatches, veriffHmac } from './veriff.client';
import { VerificamexClient, parseIneValidation } from './verificamex.client';
import { mapIneResult, mapVeriffStatus, opaqueUuid } from './identity-verification.service';

const ENV_KEYS = [
  'IDV_FORBIDDEN_DOMAINS',
  'IDV_RELAY_URL',
  'IDV_RELAY_TOKEN',
  'VERIFF_API_KEY',
  'VERIFF_SHARED_SECRET',
  'VERIFF_BASE_URL',
  'VERIFF_MODE',
  'IDV_RETURN_URL',
  'VERIFICAMEX_API_KEY',
  'VERIFICAMEX_API_URL',
];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

type Call = { url: string; init: RequestInit };
function recorder(response: () => Response): { calls: Call[]; fetchImpl: FetchLike } {
  const calls: Call[] = [];
  return { calls, fetchImpl: async (url, init) => (calls.push({ url, init }), response()) };
}

describe('candado de dominio en la salida', () => {
  it('bloquea el dominio prohibido en URL, cabeceras o cuerpo sin importar mayúsculas', () => {
    expect(findForbidden('https://api.example/x')).toBeNull();
    expect(() => assertNeutral({ url: 'https://api.example/x?cb=https://App.SeguriData.com' })).toThrow(/url/);
    expect(() => assertNeutral({ url: 'https://api.example', headers: { referer: 'https://seguridata.com' } })).toThrow(/cabecera/);
    expect(() => assertNeutral({ url: 'https://api.example', body: '{"email":"a@SEGURIDATA.com"}' })).toThrow(/cuerpo/);
    process.env.IDV_FORBIDDEN_DOMAINS = 'otra.mx, seguridata';
    expect(() => assertNeutral({ url: 'https://api.example', body: 'x@otra.mx' })).toThrow();
  });

  it('no manda la petición si menciona el dominio prohibido', async () => {
    const r = recorder(() => new Response('{}'));
    await expect(
      sendOutbound({ provider: 'veriff', url: 'https://api.example/v1/sessions', method: 'POST', body: '{"callback":"https://seguridata.com"}' }, r.fetchImpl),
    ).rejects.toThrow(/dominio/);
    expect(r.calls).toHaveLength(0);
  });

  it('directo: sin Origin ni Referer y con User-Agent genérico', async () => {
    const r = recorder(() => new Response('{}'));
    await sendOutbound({ provider: 'veriff', url: 'https://api.example/v1/x', method: 'GET' }, r.fetchImpl);
    const h = r.calls[0].init.headers as Record<string, string>;
    expect(r.calls[0].url).toBe('https://api.example/v1/x');
    expect(h['user-agent']).toBe('idv-client/1.0');
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain('origin');
    expect(r.calls[0].init.referrerPolicy).toBe('no-referrer');
  });

  it('con relay: la petición viaja descrita al relay y no directo al proveedor', async () => {
    process.env.IDV_RELAY_URL = 'https://relay-neutro.vercel.app/';
    process.env.IDV_RELAY_TOKEN = 't'.repeat(40);
    const r = recorder(() => new Response('{}'));
    await sendOutbound({ provider: 'veriff', url: 'https://api.example/v1/x', method: 'PATCH', body: '{"a":1}', headers: { 'x-auth-client': 'k' } }, r.fetchImpl);
    expect(r.calls[0].url).toBe('https://relay-neutro.vercel.app/out/veriff');
    const h = r.calls[0].init.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${'t'.repeat(40)}`);
    expect(h['x-relay-url']).toBe('https://api.example/v1/x');
    expect(h['x-relay-method']).toBe('PATCH');
    expect(JSON.parse(Buffer.from(h['x-relay-headers'], 'base64').toString())['x-auth-client']).toBe('k');
  });
});

describe('Veriff', () => {
  it('HMAC: reproduce el vector de prueba publicado por Veriff', () => {
    const payload =
      '{"verification":{"callback":"https://veriff.com","person":{"firstName":"John","lastName":"Smith"},"document":{"type":"PASSPORT","country":"EE"},"vendorData":"unique id of the end-user","timestamp":"2016-05-19T08:30:25.597Z"}}';
    const sig = veriffHmac(payload, 'abcdef12-abcd-abcd-abcd-abcdef012345');
    expect(sig).toBe('0dcab73ddd20062616d104231c7439657546a5c24e4691977da93bb854c31e25');
    expect(hmacMatches(sig, sig.toUpperCase())).toBe(true);
    expect(hmacMatches(sig, '00')).toBe(false);
    expect(hmacMatches(sig, undefined)).toBe(false);
  });

  it('sin credenciales queda apagado y lo dice', () => {
    const c = new VeriffClient();
    expect(c.configured).toBe(false);
    expect(c.problem).toMatch(/VERIFF_API_KEY/);
    process.env.VERIFF_API_KEY = 'k';
    process.env.VERIFF_SHARED_SECRET = 's';
    process.env.VERIFF_BASE_URL = 'https://api.veriff.example';
    expect(c.configured).toBe(true);
    process.env.VERIFF_MODE = 'hosted';
    expect(c.problem).toMatch(/IDV_RETURN_URL/);
  });

  it('crea la sesión sin callback en modo api, y firma media y PATCH', async () => {
    process.env.VERIFF_API_KEY = 'k';
    process.env.VERIFF_SHARED_SECRET = 's';
    process.env.VERIFF_BASE_URL = 'https://api.veriff.example';
    const c = new VeriffClient();
    const r = recorder(() => new Response(JSON.stringify({ status: 'success', verification: { id: 'sess-1', url: 'https://x' } }), { status: 201 }));
    c.fetchImpl = r.fetchImpl;
    const s = await c.createSession({ vendorData: 'ref', endUserId: 'a1b2c35d-e8f7-4d5e-8cd2-a1b2c35db3d4' });
    expect(s).toEqual({ sessionId: 'sess-1', url: null });
    const body = JSON.parse(r.calls[0].init.body as string);
    expect(body.verification.callback).toBeUndefined();
    expect(r.calls[0].url).toBe('https://api.veriff.example/v1/sessions');

    r.calls.length = 0;
    await c.uploadMedia('sess-1', 'face', Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg');
    await c.submit('sess-1');
    const [media, patch] = r.calls;
    expect(JSON.parse(media.init.body as string).image).toEqual({ context: 'face', content: 'data:image/jpeg;base64,/9j/' });
    expect((media.init.headers as Record<string, string>)['x-hmac-signature']).toBe(veriffHmac(media.init.body as string, 's'));
    expect(patch.init.method).toBe('PATCH');
    expect(JSON.parse(patch.init.body as string)).toEqual({ verification: { status: 'submitted' } });
  });

  it('webhook: acepta solo con nuestra API key y la firma del cuerpo crudo', () => {
    process.env.VERIFF_API_KEY = 'k';
    process.env.VERIFF_SHARED_SECRET = 's';
    process.env.VERIFF_BASE_URL = 'https://api.veriff.example';
    const c = new VeriffClient();
    const raw = Buffer.from('{"status":"success","verification":{"id":"sess-1","status":"approved","code":9001,"reason":null}}');
    const sig = veriffHmac(raw, 's');
    expect(c.verifyWebhook(raw, { authClient: 'k', signature: sig })?.status).toBe('approved');
    expect(c.verifyWebhook(raw, { authClient: 'otra', signature: sig })).toBeNull();
    expect(c.verifyWebhook(raw, { authClient: 'k', signature: veriffHmac('otro', 's') })).toBeNull();
    expect(c.verifyWebhook(Buffer.concat([raw, Buffer.from(' ')]), { authClient: 'k', signature: sig })).toBeNull();
  });

  it('rechaza una decisión cuya firma de respuesta no cuadra', async () => {
    process.env.VERIFF_API_KEY = 'k';
    process.env.VERIFF_SHARED_SECRET = 's';
    process.env.VERIFF_BASE_URL = 'https://api.veriff.example';
    const c = new VeriffClient();
    const body = '{"status":"success","verification":{"id":"sess-1","status":"approved","code":9001}}';
    c.fetchImpl = async () => new Response(body, { headers: { 'x-hmac-signature': veriffHmac('alterado', 's') } });
    await expect(c.decision('sess-1')).rejects.toThrow(/firma/);
    c.fetchImpl = async () => new Response(body, { headers: { 'x-hmac-signature': veriffHmac(body, 's') } });
    expect((await c.decision('sess-1'))?.code).toBe(9001);
  });

  it('estados de decisión', () => {
    expect(decisionFromPayload({ verification: { id: 'x', status: 'declined', code: 9102 } })?.code).toBe(9102);
    expect(decisionFromPayload({ nope: 1 })).toBeNull();
    expect(mapVeriffStatus('approved')).toBe('APPROVED');
    expect(mapVeriffStatus('resubmission_requested')).toBe('RESUBMIT');
    expect(mapVeriffStatus('abandoned')).toBe('EXPIRED');
    expect(mapVeriffStatus('started')).toBeNull();
  });

  it('endUserId: UUID estable y opaco', () => {
    const a = opaqueUuid('t|r|s', 'k');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(opaqueUuid('t|r|s', 'k')).toBe(a);
    expect(opaqueUuid('t|r|otro', 'k')).not.toBe(a);
  });
});

describe('Verificamex', () => {
  const TOKEN = 'token-de-prueba-verificamex-no-real';
  const img = (b: number) => ({ bytes: Buffer.from([0xff, 0xd8, 0xff, b]), mime: 'image/jpeg' });
  const ok = {
    data: {
      object: 'ine_validations',
      uuid: 'v-1',
      status: true,
      message: null,
      dataOcr: { first_name: 'ANA' },
      documentInformation: {
        documentVerifications: [
          { key: 'Biometrics_FaceMatching', name: 'Comprobación Facial', result: 'Ok' },
          { key: 'MrzHasInvalidCharacters', name: 'MRZ válido', result: 'Ok' },
        ],
      },
      reporte: 'https://storage.vmx.example/report.pdf?X-Goog-Expires=3600',
    },
  };

  it('sin token queda apagado; la URL por omisión es la API de identidad', () => {
    const c = new VerificamexClient();
    expect(c.problem).toMatch(/VERIFICAMEX_API_KEY/);
    process.env.VERIFICAMEX_API_KEY = TOKEN;
    expect(c.configured).toBe(true);
    process.env.VERIFICAMEX_API_URL = 'http://api.vmx.example';
    expect(c.problem).toMatch(/https/);
  });

  it('veredicto, uuid y revisiones fallidas de la respuesta', () => {
    expect(parseIneValidation(ok)).toMatchObject({ uuid: 'v-1', approved: true, failed: [], reportUrl: ok.data.reporte });
    const bad = parseIneValidation({
      data: { uuid: 'v-2', status: false, message: 'INE no vigente', documentInformation: { documentVerifications: [{ name: 'Fecha de Expiración', result: 'Failed' }] } },
    });
    expect(bad).toMatchObject({ approved: false, message: 'INE no vigente', failed: ['Fecha de Expiración'], reportUrl: null });
    expect(() => parseIneValidation({ data: { status: true } })).toThrow(/uuid/);
    expect(mapIneResult(true, 3)).toBe('APPROVED');
    expect(mapIneResult(false, 1)).toBe('RESUBMIT');
    expect(mapIneResult(false, 3)).toBe('DECLINED');
  });

  it('manda frente, reverso y selfie con Bearer a /identity/v2/validations/basic y descarga el certificado', async () => {
    process.env.VERIFICAMEX_API_KEY = TOKEN;
    const c = new VerificamexClient();
    const pdf = Buffer.from('%PDF-1.7 certificado');
    const r = recorder(() => new Response(JSON.stringify(ok), { status: 200 }));
    c.fetchImpl = async (url, init) => (url.startsWith('https://storage.') ? new Response(new Uint8Array(pdf), { status: 200 }) : r.fetchImpl(url, init));
    const out = await c.validateIne({ front: img(1), back: img(2), selfie: img(3) });
    expect(r.calls[0].url).toBe('https://api.verificamex.com/identity/v2/validations/basic');
    expect((r.calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(r.calls[0].init.body as string);
    expect(body.ine_front).toMatch(/^data:image\/jpeg;base64,/);
    expect(body.ine_back).toMatch(/^data:image\/jpeg;base64,/);
    expect(body.selfie).toMatch(/^data:image\/jpeg;base64,/);
    expect(out).toMatchObject({ uuid: 'v-1', approved: true });
    expect(out.certificate?.equals(pdf)).toBe(true);
    expect(JSON.stringify(out.raw)).not.toContain('report.pdf');
  });

  it('token rechazado = 503; fotos no aceptadas = 502 con el motivo', async () => {
    process.env.VERIFICAMEX_API_KEY = TOKEN;
    const c = new VerificamexClient();
    c.fetchImpl = async () => new Response('{}', { status: 401 });
    await expect(c.validateIne({ front: img(1), back: img(2), selfie: img(3) })).rejects.toMatchObject({ status: 503 });
    c.fetchImpl = async () => new Response(JSON.stringify({ message: 'El campo ine back es obligatorio.' }), { status: 422 });
    await expect(c.validateIne({ front: img(1), back: img(2), selfie: img(3) })).rejects.toThrow(/ine back/);
  });
});
