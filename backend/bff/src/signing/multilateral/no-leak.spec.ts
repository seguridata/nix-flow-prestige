import { Writable } from 'node:stream';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOG_REDACT_PATHS } from '../../common/log-redaction';
import { MultilateralSignerAdapter } from '../multilateral.adapter';
import type { SignCommand } from '../signer-adapter';
import { MultilateralClient } from './multilateral.client';
import type { MultilateralLedger } from './multilateral.ledger';
import { FIXTURE_PASSWORD, makePemFixture } from './pem.fixture';

const fixture = makePemFixture();
const KEY_BODY = fixture.encryptedKeyPem.split('\n').slice(1, 4).join('');
const CERT_BODY = fixture.certificatePem.split('\n').slice(1, 4).join('');
const SECRETS = [FIXTURE_PASSWORD, KEY_BODY, CERT_BODY, 'ECO-DE-LA-PETICION'];
const SERVICE_USER = 'usuario-servicio-sentinela';
const SERVICE_PASS = 'clave-servicio-sentinela';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const jwt = () => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.s`;

function command(password: string = FIXTURE_PASSWORD): SignCommand {
  return {
    method: 'MULTILATERAL',
    signerId: 'maria',
    documentId: 'doc-1',
    tenantId: 'seguridata',
    signatureRequestId: 'sr-1',
    documentHash: 'a'.repeat(64),
    pdfBytes: Buffer.from('%PDF-1.7'),
    isLastSigner: true,
    multilateral: { certificatePem: fixture.certificatePem, privateKeyPem: fixture.encryptedKeyPem, password },
  };
}

/** Libro vacío: ninguna firma registrada antes, y lo que se anote no sale a ningún lado. */
const emptyLedger = () =>
  ({
    registered: async () => null,
    recordProcess: async () => undefined,
    recordRegistered: async () => undefined,
  }) as unknown as MultilateralLedger;

type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

function stubService(routes: Record<string, Route> = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      for (const [fragment, route] of Object.entries(routes)) if (url.includes(fragment)) return route(url, init);
      if (url.includes('/user?')) return json(200, { token: `Bearer ${jwt()}` });
      if (url.endsWith('/multilateral/')) return json(200, { multilateralId: 'ml-1' });
      if (url.includes('/getHash/')) return json(200, { hash: 'ab'.repeat(32) });
      if (url.includes('/update/')) return json(200, {});
      return json(404, {});
    }),
  );
}

/** Ejecuta la firma y devuelve todo lo que pudo salir: el error serializado y lo escrito en stdout/stderr. */
async function runAndCollect(cmd: SignCommand): Promise<string> {
  const written: string[] = [];
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => (written.push(String(chunk)), true)),
  ];
  let caught: unknown;
  try {
    await new MultilateralSignerAdapter(new MultilateralClient(), emptyLedger()).sign(cmd);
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
  for (const secret of [...SECRETS, SERVICE_USER, SERVICE_PASS]) expect(output).not.toContain(secret);
}

describe('la llave y la contraseña no salen en errores ni en logs', () => {
  it('contraseña incorrecta de la llave', async () => {
    stubService();
    const out = await runAndCollect(command('contraseña-mal-puesta'));
    expect(out).toContain('INVALID_SIGNING_MATERIAL');
    expectNoLeak(out);
  });

  it('el servicio rechaza el registro y repite la petición en su error', async () => {
    stubService({
      '/update/': () => json(400, { message: `ECO-DE-LA-PETICION ${FIXTURE_PASSWORD} ${KEY_BODY} ${CERT_BODY}` }),
    });
    const out = await runAndCollect(command());
    expect(out).toContain('MULTILATERAL_REJECTED');
    expectNoLeak(out);
  });

  it('el inicio de sesión falla y el servicio devuelve las credenciales', async () => {
    stubService({ '/user?': () => json(401, { message: `${SERVICE_USER}/${SERVICE_PASS} inválidos ECO-DE-LA-PETICION` }) });
    const out = await runAndCollect(command());
    expect(out).toContain('MULTILATERAL_REJECTED');
    expectNoLeak(out);
  });

  it('el servicio no contesta (tiempo agotado)', async () => {
    stubService({
      '/getHash/': (_url, init) =>
        new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
    });
    const out = await runAndCollect(command());
    expect(out).toContain('MULTILATERAL_UNAVAILABLE');
    expectNoLeak(out);
  });

  it('el servicio responde con un 5xx que repite el cuerpo', async () => {
    stubService({ '/update/': () => json(502, { detail: `ECO-DE-LA-PETICION ${KEY_BODY}` }) });
    const out = await runAndCollect(command());
    expectNoLeak(out);
  });
});

describe('redacción de pino', () => {
  it('oculta el material de firma aunque un log llegara a incluir el cuerpo de la petición', () => {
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
        body: {
          multilateralPassword: FIXTURE_PASSWORD,
          multilateralPrivateKey: KEY_BODY,
          multilateralCertificate: CERT_BODY,
          method: 'MULTILATERAL',
        },
      },
    });
    const line = chunks.join('');
    expect(line).not.toContain(FIXTURE_PASSWORD);
    expect(line).not.toContain(KEY_BODY);
    expect(line).not.toContain(CERT_BODY);
    expect(line).not.toContain('Bearer abc');
    expect(line).toContain('MULTILATERAL'); // el resto del cuerpo sigue visible
  });
});
