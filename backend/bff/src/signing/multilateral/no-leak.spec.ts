import { Writable } from 'node:stream';
import { X509Certificate } from 'node:crypto';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOG_REDACT_PATHS } from '../../common/log-redaction';
import { MultilateralSignerAdapter } from '../multilateral.adapter';
import type { SignCommand } from '../signer-adapter';
import { MultilateralClient } from './multilateral.client';
import type { BegunSignature, MultilateralLedger } from './multilateral.ledger';
import { makePemFixture } from './pem.fixture';
import { buildClientPkcs7 } from './pkcs7.fixture';

const fixture = makePemFixture();
const HASH = Buffer.from('cd'.repeat(32), 'hex');
const SERVICE_USER = 'usuario-servicio-sentinela';
const SERVICE_PASS = 'clave-servicio-sentinela';
const ECHO = 'ECO-DE-LA-PETICION';
const SECRETS = [SERVICE_USER, SERVICE_PASS, ECHO];
const PKCS7 = buildClientPkcs7({ certificatePem: fixture.certificatePem, privateKeyPem: fixture.privateKeyPem, hash: HASH });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const jwt = () => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.s`;

/** Libro con un hash ya pedido para este firmante: el flujo de firma arranca en el paso 2. */
function begunLedger(): MultilateralLedger {
  const begun: BegunSignature = {
    processId: 'ml-1',
    hash: HASH.toString('hex'),
    certificateDer: new X509Certificate(fixture.certificatePem).raw.toString('base64'),
    certificate: { serialNumber: '01A2B3C4D5', subject: 'CN=Firmante de Prueba', issuer: 'CN=Firmante de Prueba', notBefore: 'a', notAfter: 'b' },
    begunAt: new Date(),
  };
  return {
    registered: async () => null,
    begun: async () => begun,
    recordProcess: async (_r: string, _t: string, p: string) => p,
    recordBegun: async () => undefined,
    recordRegistered: async () => undefined,
    discardBegun: async () => undefined,
  } as unknown as MultilateralLedger;
}

const command = (): SignCommand => ({
  method: 'MULTILATERAL',
  signerId: 'maria',
  documentId: 'doc-1',
  tenantId: 'seguridata',
  signatureRequestId: 'sr-1',
  documentHash: 'a'.repeat(64),
  pdfBytes: Buffer.from('%PDF-1.7'),
  isLastSigner: true,
  multilateral: { pkcs7: PKCS7 },
});

type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

function stubService(routes: Record<string, Route> = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      for (const [fragment, route] of Object.entries(routes)) if (url.includes(fragment)) return route(url, init);
      if (url.includes('/user?')) return json(200, { token: `Bearer ${jwt()}` });
      if (url.includes('/status/')) return json(200, { documentStatus: 'INITIATED' });
      if (url.includes('/update/')) return json(200, {});
      return json(404, {});
    }),
  );
}

/** Ejecuta la firma y devuelve todo lo que pudo salir: el error serializado y lo escrito en stdout/stderr. */
async function runAndCollect(): Promise<string> {
  const written: string[] = [];
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
  ];
  let caught: unknown;
  try {
    await new MultilateralSignerAdapter(new MultilateralClient(), begunLedger()).sign(command());
  } catch (e) {
    caught = e;
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
  const error = caught
    ? JSON.stringify({ ...(caught as object), message: (caught as Error).message }) + String((caught as Error).stack)
    : '';
  return error + written.join('');
}

beforeEach(() => {
  process.env.MULTILATERAL_BASE_URL = 'https://multilateral.test/ssignrest16';
  process.env.MULTILATERAL_USER = SERVICE_USER;
  process.env.MULTILATERAL_PASSWORD = SERVICE_PASS;
  process.env.MULTILATERAL_TIMEOUT_MS = '50';
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ['BASE_URL', 'USER', 'PASSWORD', 'TIMEOUT_MS']) delete process.env[`MULTILATERAL_${k}`];
});

function expectNoLeak(output: string) {
  for (const secret of SECRETS) expect(output).not.toContain(secret);
}

describe('las credenciales del servicio y los ecos de sus errores no salen en errores ni en logs', () => {
  it('el servicio rechaza el registro y repite la petición en su error', async () => {
    stubService({ '/update/': () => json(400, { message: `${ECHO} ${SERVICE_PASS} ${PKCS7.toString('base64')}` }) });
    const out = await runAndCollect();
    expect(out).toContain('MULTILATERAL_HASH_STALE');
    expectNoLeak(out);
    expect(out).not.toContain(PKCS7.toString('base64').slice(0, 60));
  });

  it('el inicio de sesión falla y el servicio devuelve las credenciales', async () => {
    stubService({ '/user?': () => json(401, { message: `${SERVICE_USER}/${SERVICE_PASS} inválidos ${ECHO}` }) });
    const out = await runAndCollect();
    expect(out).toContain('MULTILATERAL_REJECTED');
    expectNoLeak(out);
  });

  it('el servicio no contesta (tiempo agotado)', async () => {
    stubService({
      '/status/': (_url, init) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
    });
    const out = await runAndCollect();
    expect(out).toContain('MULTILATERAL_UNAVAILABLE');
    expectNoLeak(out);
  });

  it('el servicio responde con un 5xx que repite el cuerpo', async () => {
    stubService({ '/update/': () => json(502, { detail: `${ECHO} ${SERVICE_PASS}` }) });
    expectNoLeak(await runAndCollect());
  });
});

describe('redacción de pino (defensa en profundidad)', () => {
  it('oculta cualquier campo de llave o contraseña aunque un log llegara a incluir el cuerpo de la petición', () => {
    const chunks: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString());
        cb();
      },
    });
    const logger = pino({ redact: [...LOG_REDACT_PATHS] }, sink);
    logger.info({
      req: {
        headers: { authorization: 'Bearer abc', cookie: 'sid=1' },
        body: { multilateralPassword: 'CLAVE-X', multilateralPrivateKey: 'LLAVE-X', multilateralCertificate: 'CERT-X', method: 'MULTILATERAL' },
      },
    });
    const line = chunks.join('');
    for (const secret of ['CLAVE-X', 'LLAVE-X', 'CERT-X', 'Bearer abc']) expect(line).not.toContain(secret);
    expect(line).toContain('MULTILATERAL');
  });
});
