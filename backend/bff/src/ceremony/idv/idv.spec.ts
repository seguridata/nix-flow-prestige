// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertNeutral, findForbidden, sendOutbound, type FetchLike } from './outbound';
import { VeriffClient, decisionFromPayload, hmacMatches, veriffHmac } from './veriff.client';
import { VerificamexClient, flowFrom, signatureIdsOf, unwrapOne } from './verificamex.client';
import { constanciaPdf, mapVeriffStatus, mapVerificamexStatus, opaqueUuid } from './identity-verification.service';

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
  'VERIFICAMEX_COMPANY_ID',
  'IDV_ALIAS_EMAIL_DOMAIN',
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
  it('sin credenciales queda apagado y lo dice', () => {
    const c = new VerificamexClient();
    expect(c.problem).toMatch(/VERIFICAMEX_API_KEY/);
    process.env.VERIFICAMEX_API_KEY = 'id:secret';
    process.env.VERIFICAMEX_API_URL = 'https://api.vmx.example';
    process.env.VERIFICAMEX_COMPANY_ID = 'c1';
    process.env.IDV_ALIAS_EMAIL_DOMAIN = 'neutro.example';
    expect(c.configured).toBe(true);
    process.env.VERIFICAMEX_API_KEY = 'sin-dos-puntos';
    expect(c.problem).toMatch(/id:secret/);
  });

  it('el correo del firmante es un alias opaco en el dominio neutro', () => {
    process.env.VERIFICAMEX_API_KEY = 'id:secret';
    process.env.IDV_ALIAS_EMAIL_DOMAIN = 'neutro.example';
    const c = new VerificamexClient();
    expect(c.aliasEmail('ref')).toMatch(/^v-[0-9a-f]{24}@neutro\.example$/);
  });

  it('lee el documento, los firmantes y el flujo en las formas que acepta', () => {
    expect(unwrapOne({ data: [{ id: 'd1' }] })).toEqual({ id: 'd1' });
    expect(signatureIdsOf({ id: 'd1', relationships: { signatures: { data: [{ id: 's1' }] } } })).toEqual(['s1']);
    expect(signatureIdsOf({ id: 'd1', document: { signatures: [{ signatureId: 's2' }] } })).toEqual(['s2']);
    const flow = flowFrom(
      {
        data: {
          id: 'f1',
          links: { self: 'https://api.vmx.example/v1/x', verification: 'https://valida.vmx.example/abc' },
          attributes: { status: 'ERROR', try: 2, errorMessage: 'INE ilegible', verificamexResponse: { renapo: {} } },
        },
      },
      'api.vmx.example',
    );
    expect(flow).toMatchObject({ flowId: 'f1', status: 'ERROR', tries: 2, url: 'https://valida.vmx.example/abc', errorMessage: 'INE ilegible' });
    expect(mapVerificamexStatus(flow!)).toBe('RESUBMIT');
    expect(mapVerificamexStatus({ status: 'ERROR', tries: 3 })).toBe('DECLINED');
    expect(mapVerificamexStatus({ status: 'COMPLETED', tries: 1 })).toBe('APPROVED');
    expect(flowFrom({ data: { links: { self: 'https://api.vmx.example/x' } } }, 'api.vmx.example')).toBeNull();
  });

  it('sin enlace alojado responde VERIFICAMEX_NO_LINK, no inventa uno', async () => {
    process.env.VERIFICAMEX_API_KEY = 'id:secret';
    process.env.VERIFICAMEX_API_URL = 'https://api.vmx.example';
    process.env.VERIFICAMEX_COMPANY_ID = 'c1';
    process.env.IDV_ALIAS_EMAIL_DOMAIN = 'neutro.example';
    const c = new VerificamexClient();
    c.fetchImpl = async () => new Response(JSON.stringify({ data: { id: 'f1', links: { self: 'https://api.vmx.example/x' }, attributes: { status: 'ON_HOLD' } } }), { status: 201 });
    await expect(c.createFlow('s1')).rejects.toMatchObject({ response: { error: 'VERIFICAMEX_NO_LINK' } });
  });

  it('crea el documento con notificaciones apagadas, sin marca y sube la constancia, no el documento real', async () => {
    process.env.VERIFICAMEX_API_KEY = 'id:secret';
    process.env.VERIFICAMEX_API_URL = 'https://api.vmx.example';
    process.env.VERIFICAMEX_COMPANY_ID = 'c1';
    process.env.IDV_ALIAS_EMAIL_DOMAIN = 'neutro.example';
    const c = new VerificamexClient();
    const replies = [{ data: { id: 'd1', relationships: { signatures: { data: [{ id: 's1' }] } } } }, { data: { id: 'd1' } }];
    const r = recorder(() => new Response(JSON.stringify(replies.shift()), { status: 201 }));
    c.fetchImpl = r.fetchImpl;
    const pdf = await constanciaPdf('ref123', 'a'.repeat(64));
    const out = await c.createSignerDocument({ ref: 'ref123', name: 'Ana Pérez', pdf, filename: 'verificacion-ref.pdf' });
    expect(out).toEqual({ documentId: 'd1', signatureId: 's1' });
    const created = JSON.parse(r.calls[0].init.body as string);
    expect(created).toMatchObject({ notification_mode: 'DISABLED', mode_logo: 'NO_BRANDING', config: { allow_type_signatures: ['VERIFICAMEX'] } });
    expect(created.signatures[0].email).toMatch(/@neutro\.example$/);
    expect((r.calls[0].init.headers as Record<string, string>)['x-api-key']).toBe('id:secret');
    expect(r.calls[1].url).toBe('https://api.vmx.example/v1/documents/d1');
    expect((r.calls[1].init.headers as Record<string, string>)['content-type']).toMatch(/^multipart\/form-data; boundary=/);
  });

  it('la constancia no trae productor ni creador', async () => {
    const pdf = (await constanciaPdf('ref', 'b'.repeat(64))).toString('latin1');
    expect(pdf).not.toMatch(/pdf-lib/i);
    expect(pdf).toMatch(/^%PDF-/);
  });
});
