import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MultilateralClient } from './multilateral.client';

const BASE = 'https://multilateral.test/ssignrest16';
const STATUS_BASE = 'https://multilateral.test/ssignrest';
const USER = 'usuario-prueba';
const PASS = 'clave-prueba-123';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** JWT de prueba con `exp` en el futuro (segundos). */
const jwt = (expInSeconds = 3600) => `h.${b64url({ exp: Math.floor(Date.now() / 1000) + expInSeconds })}.s`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function stubFetch(handler: Handler) {
  const fn = vi.fn(async (input: string | URL, init: RequestInit = {}) => handler(String(input), init));
  vi.stubGlobal('fetch', fn);
  return fn;
}

const PDF_EVIDENCE = { sequence: '1', data: Buffer.from('%PDF-1.7 firmado').toString('base64'), evidenceType: 'PDF', base64: false, info: '' };
const NOM_EVIDENCE = { sequence: '1', data: Buffer.from([0x30, 0x03, 0x02, 0x01, 0x00]).toString('base64'), evidenceType: 'NOM2016', base64: false, info: '' };

/** Servicio simulado con las formas que devolvió el servicio real (ver `multilateral-responses.ts`). */
function happyService(overrides: Record<string, Handler> = {}) {
  const token = jwt();
  return stubFetch((url, init) => {
    for (const [fragment, h] of Object.entries(overrides)) if (url.includes(fragment)) return h(url, init);
    if (url.includes('/user?')) return json(200, { userName: 'u', enabled: true, token: `Bearer ${token}` });
    if (url.endsWith('/multilateral/')) return json(200, { multilateralId: 4321, hexHash: 'CD'.repeat(32), hash: 'x' });
    if (url.includes('/multilateral/getHash/'))
      return json(200, { hexHash: 'AB'.repeat(32), hash: Buffer.from('ab'.repeat(32), 'hex').toString('base64') });
    if (url.includes('/multilateral/update/'))
      return json(200, { sequence: '9', data: 'dHNw', evidenceType: 'TSP', base64: false, info: '' });
    if (url.includes('/multilateral/finalize/')) return json(200, [PDF_EVIDENCE, NOM_EVIDENCE]);
    if (url.includes('/multilateral/status/')) return json(200, { documentStatus: 'CLOSED' });
    return json(404, {});
  });
}

function bodyOf(call: unknown[]) {
  return JSON.parse(String((call[1] as RequestInit).body));
}

beforeEach(() => {
  process.env.MULTILATERAL_BASE_URL = BASE;
  process.env.MULTILATERAL_STATUS_BASE_URL = STATUS_BASE;
  process.env.MULTILATERAL_USER = USER;
  process.env.MULTILATERAL_PASSWORD = PASS;
  process.env.MULTILATERAL_TIMEOUT_MS = '200';
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ['BASE_URL', 'STATUS_BASE_URL', 'USER', 'PASSWORD', 'TIMEOUT_MS']) delete process.env[`MULTILATERAL_${k}`];
});

describe('MultilateralClient', () => {
  it('isConfigured es false si falta alguna variable', () => {
    delete process.env.MULTILATERAL_PASSWORD;
    expect(new MultilateralClient().isConfigured()).toBe(false);
    process.env.MULTILATERAL_PASSWORD = PASS;
    expect(new MultilateralClient().isConfigured()).toBe(true);
  });

  it('sin configuración lanza MULTILATERAL_NOT_CONFIGURED y no llama a la red', async () => {
    delete process.env.MULTILATERAL_BASE_URL;
    const fetchMock = happyService();
    await expect(new MultilateralClient().createProcess('a.pdf', Buffer.from('x'), 2)).rejects.toMatchObject({
      response: { error: 'MULTILATERAL_NOT_CONFIGURED' },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('inicia sesión una sola vez para dos operaciones mientras el token no caduque', async () => {
    const fetchMock = happyService();
    const client = new MultilateralClient();
    await client.createProcess('a.pdf', Buffer.from('x'), 2);
    await client.getHash('ml-1', Buffer.from('cert'));
    const logins = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/user?'));
    expect(logins).toHaveLength(1);
    const loginUrl = new URL(String(logins[0]![0]));
    expect(loginUrl.searchParams.get('user')).toBe(USER);
    expect(loginUrl.searchParams.get('password')).toBe(PASS);
    const op = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/multilateral/'))!;
    expect(((op[1] as RequestInit).headers as Record<string, string>).Authorization).toMatch(/^Bearer h\./);
  });

  it('vuelve a iniciar sesión y reintenta una vez tras un 401', async () => {
    let first = true;
    const fetchMock = happyService({
      '/multilateral/': (url) => {
        if (!url.endsWith('/multilateral/')) return json(404, {});
        if (first) {
          first = false;
          return json(401, {});
        }
        return json(200, { multilateralId: 77 });
      },
    });
    const out = await new MultilateralClient().createProcess('a.pdf', Buffer.from('x'), 2);
    expect(out.processId).toBe('77');
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/user?'))).toHaveLength(2);
  });

  it('createProcess manda el PDF en base64 con los campos que exige el servicio y devuelve el id como texto', async () => {
    const fetchMock = happyService();
    const out = await new MultilateralClient().createProcess('contrato.pdf', Buffer.from('%PDF-1.7 hola'), 3);
    expect(out).toEqual({ processId: '4321' });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/multilateral/'))!;
    expect((call[1] as RequestInit).method).toBe('POST');
    expect(bodyOf(call)).toEqual({
      data: 'contrato.pdf',
      document2Sign: { base64: true, data: Buffer.from('%PDF-1.7 hola').toString('base64'), name: 'contrato.pdf' },
      hashAlg: 'SHA256',
      processType: 'PDF',
      totalSigners: 3,
    });
  });

  it('createProcess no llama al servicio sin un número de firmantes válido', async () => {
    const fetchMock = happyService();
    for (const n of [0, -1, 1.5, Number.NaN]) {
      await expect(new MultilateralClient().createProcess('a.pdf', Buffer.from('x'), n)).rejects.toBeInstanceOf(RangeError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('createProcess rechaza un id que no es número', async () => {
    happyService({ '/multilateral/': (url) => (url.endsWith('/multilateral/') ? json(200, { multilateralId: 'abc' }) : json(404, {})) });
    await expect(new MultilateralClient().createProcess('a.pdf', Buffer.from('x'), 1)).rejects.toMatchObject({
      response: { error: 'MULTILATERAL_REJECTED' },
    });
  });

  it('getHash manda el certificado en base64 con evidenceType CERTIFICATE y devuelve el hash en bytes', async () => {
    const fetchMock = happyService();
    const hash = await new MultilateralClient().getHash('ml-1', Buffer.from('cert-der'));
    expect(hash.equals(Buffer.from('ab'.repeat(32), 'hex'))).toBe(true);
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/multilateral/getHash/ml-1'))!;
    expect(bodyOf(call)).toEqual({
      signerCertificate: { base64: true, data: Buffer.from('cert-der').toString('base64'), evidenceType: 'CERTIFICATE' },
    });
  });

  it('getHash usa `hash` en base64 si no viene `hexHash`', async () => {
    happyService({ '/multilateral/getHash/': () => json(200, { hash: Buffer.from('cd'.repeat(32), 'hex').toString('base64') }) });
    const hash = await new MultilateralClient().getHash('ml-1', Buffer.from('c'));
    expect(hash.toString('hex')).toBe('cd'.repeat(32));
  });

  it('registerSignature manda serial y firma en base64 con nombre', async () => {
    const fetchMock = happyService();
    await new MultilateralClient().registerSignature('ml-1', { serial: '12345', pkcs7: Buffer.from('p7'), name: 'Firma.pdf' });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/multilateral/update/ml-1'))!;
    expect(bodyOf(call)).toEqual({
      serial: '12345',
      signedMessage: { base64: true, data: Buffer.from('p7').toString('base64'), name: 'Firma.pdf' },
    });
  });

  it('registerSignature acepta la evidencia TSP del servicio o un 200 vacío', async () => {
    happyService();
    await expect(
      new MultilateralClient().registerSignature('ml-1', { serial: '1', pkcs7: Buffer.from('p7'), name: 'F.pdf' }),
    ).resolves.toBeUndefined();
    happyService({ '/multilateral/update/': () => new Response('', { status: 200 }) });
    await expect(
      new MultilateralClient().registerSignature('ml-1', { serial: '1', pkcs7: Buffer.from('p7'), name: 'F.pdf' }),
    ).resolves.toBeUndefined();
  });

  it('registerSignature rechaza un 200 cuyo cuerpo declara un error', async () => {
    for (const body of [{ error: 'firma inválida' }, { errorMessage: 'x' }, { errors: ['x'] }, { status: 'ERROR' }, { status: 'FAILED' }]) {
      happyService({ '/multilateral/update/': () => json(200, body) });
      await expect(
        new MultilateralClient().registerSignature('ml-1', { serial: '1', pkcs7: Buffer.from('p7'), name: 'F.pdf' }),
      ).rejects.toMatchObject({ response: { error: 'MULTILATERAL_REJECTED' } });
    }
  });

  it('finalize usa GET con /false y devuelve la evidencia PDF', async () => {
    const fetchMock = happyService();
    const out = await new MultilateralClient().finalize('ml-1');
    expect(out.signedPdf?.toString()).toBe('%PDF-1.7 firmado');
    expect(out.nom151?.equals(Buffer.from([0x30, 0x03, 0x02, 0x01, 0x00]))).toBe(true);
    happyService({ '/multilateral/finalize/': () => json(200, [{ ...NOM_EVIDENCE, data: Buffer.from('no es DER').toString('base64') }]) });
    expect(await new MultilateralClient().finalize('ml-1')).toEqual({});
    happyService({ '/multilateral/finalize/': () => json(200, [{ ...PDF_EVIDENCE, data: Buffer.from('no es pdf').toString('base64') }]) });
    expect(await new MultilateralClient().finalize('ml-1')).toEqual({});
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/multilateral/finalize/'))!;
    expect(String(call[0])).toBe(`${BASE}/multilateral/finalize/ml-1/false`);
    expect((call[1] as RequestInit).method).toBe('GET');
  });

  it('status usa la base de estado y traduce el estado remoto', async () => {
    const fetchMock = happyService();
    expect((await new MultilateralClient().status('ml-1')).state).toBe('COMPLETED');
    expect(String(fetchMock.mock.calls.find((c) => String(c[0]).includes('/status/'))![0])).toBe(
      `${STATUS_BASE}/multilateral/status/ml-1`,
    );

    happyService({ '/status/': () => json(200, { documentStatus: 'INITIATED' }) });
    expect((await new MultilateralClient().status('ml-1')).state).toBe('PENDING');

    happyService({ '/status/': () => json(200, { documentStatus: 'CANCELED' }) });
    expect((await new MultilateralClient().status('ml-1')).state).toBe('FAILED');

    happyService({ '/status/': () => json(200, { status: 'CLOSED' }) });
    await expect(new MultilateralClient().status('ml-1')).rejects.toMatchObject({ response: { error: 'MULTILATERAL_REJECTED' } });
  });

  it('agota el tiempo y lanza MULTILATERAL_UNAVAILABLE', async () => {
    stubFetch(
      (url, init) =>
        new Promise<Response>((resolve, reject) => {
          // El login responde bien; es la operación la que no contesta.
          if (url.includes('/user?')) return resolve(json(200, { token: `Bearer ${jwt()}` }));
          init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    process.env.MULTILATERAL_TIMEOUT_MS = '30';
    const started = Date.now();
    await expect(new MultilateralClient().createProcess('a.pdf', Buffer.from('x'), 2)).rejects.toMatchObject({
      response: { error: 'MULTILATERAL_UNAVAILABLE' },
    });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('un 5xx es UNAVAILABLE y un 4xx es REJECTED', async () => {
    happyService({ '/multilateral/getHash/': () => json(503, {}) });
    await expect(new MultilateralClient().getHash('ml-1', Buffer.from('c'))).rejects.toMatchObject({
      response: { error: 'MULTILATERAL_UNAVAILABLE' },
    });
    happyService({ '/multilateral/getHash/': () => json(422, {}) });
    await expect(new MultilateralClient().getHash('ml-1', Buffer.from('c'))).rejects.toMatchObject({
      response: { error: 'MULTILATERAL_REJECTED' },
    });
  });

  it('un error del servicio no copia su cuerpo ni la URL ni las credenciales en el mensaje', async () => {
    happyService({
      '/multilateral/update/': () => json(400, { message: 'SECRETO-DEL-SERVICIO eco de la petición', detail: PASS }),
    });
    let caught: unknown;
    try {
      await new MultilateralClient().registerSignature('ml-1', { serial: '1', pkcs7: Buffer.from('p7'), name: 'F.pdf' });
    } catch (e) {
      caught = e;
    }
    const text = JSON.stringify(caught) + String((caught as Error).message);
    expect(text).not.toContain('SECRETO-DEL-SERVICIO');
    expect(text).not.toContain(PASS);
    expect(text).not.toContain(USER);
    expect(text).not.toContain('multilateral.test');
  });

  it('un fallo de inicio de sesión no filtra las credenciales', async () => {
    stubFetch(() => json(401, { message: `credenciales ${USER}/${PASS} inválidas` }));
    let caught: unknown;
    try {
      await new MultilateralClient().createProcess('a.pdf', Buffer.from('x'), 2);
    } catch (e) {
      caught = e;
    }
    const text = JSON.stringify(caught) + String((caught as Error).message);
    expect(text).not.toContain(PASS);
    expect(text).not.toContain(USER);
    expect(caught).toMatchObject({ response: { error: 'MULTILATERAL_REJECTED' } });
  });
});
