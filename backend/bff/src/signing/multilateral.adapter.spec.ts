import { createHash, X509Certificate } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { BadGatewayException } from '@nestjs/common';
import { MULTILATERAL_CLOSE_PREFIX, MultilateralSignerAdapter, type MultilateralBeginCommand } from './multilateral.adapter';
import type { MultilateralClient } from './multilateral/multilateral.client';
import type { BegunSignature, MultilateralLedger, RegisteredSignature } from './multilateral/multilateral.ledger';
import { makePemFixture } from './multilateral/pem.fixture';
import { buildClientPkcs7 } from './multilateral/pkcs7.fixture';
import type { SignCommand } from './signer-adapter';

const owner = makePemFixture();
const other = makePemFixture({ cn: 'Otra Persona' });
const CERT_DER = new X509Certificate(owner.certificatePem).raw;
const HASH = Buffer.from('cd'.repeat(32), 'hex');
const PDF = Buffer.from('%PDF-1.7 original');
const SIGNED_PDF = Buffer.from('%PDF-1.7 firmado por todos');
const TTL_MS = 15 * 60_000;

const pkcs7For = (over: Partial<Parameters<typeof buildClientPkcs7>[0]> = {}) =>
  buildClientPkcs7({ certificatePem: owner.certificatePem, privateKeyPem: owner.privateKeyPem, hash: HASH, ...over });

function fakeClient(overrides: Partial<Record<keyof MultilateralClient, unknown>> = {}) {
  const client = {
    isConfigured: vi.fn(() => true),
    createProcess: vi.fn(async () => ({ processId: 'ml-nuevo' })),
    getHash: vi.fn(async () => HASH),
    registerSignature: vi.fn(async () => undefined),
    finalize: vi.fn(async () => ({ signedPdf: SIGNED_PDF })),
    status: vi.fn(async () => ({ state: 'PENDING' as const })),
    ...overrides,
  };
  return client as typeof client & MultilateralClient;
}

/** Libro en memoria: mismo contrato que `MultilateralLedger`, sin base de datos. */
function memoryLedger(seed: { begun?: Partial<BegunSignature>; registered?: RegisteredSignature } = {}) {
  let begunRow: BegunSignature | null = seed.begun
    ? {
        processId: 'ml-9',
        hash: HASH.toString('hex'),
        certificateDer: CERT_DER.toString('base64'),
        certificate: { serialNumber: '01A2B3C4D5', subject: 'CN=Firmante de Prueba', issuer: 'CN=Firmante de Prueba', notBefore: 'a', notAfter: 'b' },
        begunAt: new Date(),
        ...seed.begun,
      }
    : null;
  let registeredRow: RegisteredSignature | null = seed.registered ?? null;
  const ledger = {
    registered: vi.fn(async () => registeredRow),
    hasRegistered: vi.fn(async () => registeredRow !== null),
    begun: vi.fn(async () => begunRow),
    recordProcess: vi.fn(async (_r: string, _t: string, processId: string) => processId),
    recordBegun: vi.fn(async (input: Omit<BegunSignature, 'begunAt'>) => {
      begunRow = { ...input, begunAt: new Date() };
    }),
    discardBegun: vi.fn(async () => {
      begunRow = null;
    }),
    recordRegistered: vi.fn(async (input: RegisteredSignature) => {
      registeredRow = input;
      begunRow = null;
    }),
  };
  return ledger as typeof ledger & MultilateralLedger;
}

const begin = (over: Partial<MultilateralBeginCommand> = {}): MultilateralBeginCommand => ({
  signatureRequestId: 'sr-1',
  tenantId: 'seguridata',
  signerId: 'maria',
  documentId: 'doc-1',
  certificatePem: owner.certificatePem,
  totalSigners: 2,
  loadPdf: async () => PDF,
  ...over,
});

const sign = (over: Partial<SignCommand> = {}): SignCommand => ({
  method: 'MULTILATERAL',
  signerId: 'maria',
  signerName: 'María Prueba',
  documentId: 'doc-1',
  tenantId: 'seguridata',
  signatureRequestId: 'sr-1',
  documentHash: 'a'.repeat(64),
  pdfBytes: PDF,
  isLastSigner: false,
  multilateral: { pkcs7: pkcs7For() },
  ...over,
});

const adapter = (client = fakeClient(), ledger = memoryLedger()) => ({ adapter: new MultilateralSignerAdapter(client, ledger), client, ledger });

describe('MultilateralSignerAdapter.begin', () => {
  it('un certificado inválido lanza 400 sin tocar el servicio ni el libro', async () => {
    const { adapter: a, client, ledger } = adapter();
    await expect(a.begin(begin({ certificatePem: 'no es un certificado' }))).rejects.toMatchObject({ status: 400, response: { error: 'INVALID_CERTIFICATE' } });
    expect(client.createProcess).not.toHaveBeenCalled();
    expect(client.getHash).not.toHaveBeenCalled();
    expect(ledger.recordBegun).not.toHaveBeenCalled();
  });

  it('crea el proceso, lo anota y pide el hash con el certificado público', async () => {
    const order: string[] = [];
    const client = fakeClient({
      createProcess: vi.fn(async () => (order.push('create'), { processId: 'ml-nuevo' })),
      getHash: vi.fn(async () => (order.push('hash'), HASH)),
    });
    const ledger = memoryLedger();
    ledger.recordProcess.mockImplementation(async (_r, _t, p) => (order.push('record'), p));
    const out = await new MultilateralSignerAdapter(client, ledger).begin(begin());
    expect(order).toEqual(['create', 'record', 'hash']);
    expect(client.createProcess).toHaveBeenCalledWith('doc-1.pdf', PDF, 2);
    expect(ledger.recordProcess).toHaveBeenCalledWith('sr-1', 'seguridata', 'ml-nuevo');
    expect(client.getHash).toHaveBeenCalledWith('ml-nuevo', CERT_DER);
    expect(out).toEqual({ hash: HASH.toString('hex') });
  });

  it('usa el proceso ganador si otra petición lo creó primero', async () => {
    const ledger = memoryLedger();
    ledger.recordProcess.mockImplementation(async () => 'ml-ganador');
    const { adapter: a, client } = adapter(fakeClient(), ledger);
    await a.begin(begin());
    expect(client.getHash).toHaveBeenCalledWith('ml-ganador', CERT_DER);
  });

  it('con un proceso existente no crea otro y comprueba que sigue abierto', async () => {
    const { adapter: a, client } = adapter();
    await a.begin(begin({ multilateralProcessId: 'ml-previo' }));
    expect(client.createProcess).not.toHaveBeenCalled();
    expect(client.status).toHaveBeenCalledWith('ml-previo');
    expect(client.getHash).toHaveBeenCalledWith('ml-previo', CERT_DER);
  });

  it('un proceso cerrado o fallido lanza 409 y no pide el hash', async () => {
    for (const [state, code] of [['COMPLETED', 'MULTILATERAL_PROCESS_CLOSED'], ['FAILED', 'MULTILATERAL_PROCESS_FAILED']] as const) {
      const client = fakeClient({ status: vi.fn(async () => ({ state })) });
      await expect(adapter(client).adapter.begin(begin({ multilateralProcessId: 'ml-previo' }))).rejects.toMatchObject({ status: 409, response: { error: code } });
      expect(client.getHash).not.toHaveBeenCalled();
    }
  });

  it('guarda el hash y el certificado en el libro como BEGUN', async () => {
    const { adapter: a, ledger } = adapter();
    await a.begin(begin());
    expect(ledger.recordBegun).toHaveBeenCalledWith(
      expect.objectContaining({
        signatureRequestId: 'sr-1',
        signerId: 'maria',
        processId: 'ml-nuevo',
        hash: HASH.toString('hex'),
        certificateDer: CERT_DER.toString('base64'),
        certificate: expect.objectContaining({ serialNumber: expect.any(String), subject: expect.stringContaining('Firmante de Prueba') }),
      }),
    );
  });

  it('con la firma ya registrada responde registered y no llama al servicio', async () => {
    const registered: RegisteredSignature = { processId: 'ml-9', signatureHash: 'e'.repeat(64), pkcs7: 'UDc=', certificate: { serialNumber: '01', subject: 's', issuer: 'i', notBefore: 'a', notAfter: 'b' } };
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ registered }));
    await expect(a.begin(begin())).resolves.toEqual({ registered: true });
    expect(client.getHash).not.toHaveBeenCalled();
    expect(client.createProcess).not.toHaveBeenCalled();
  });

  it('repetir begin con el mismo certificado devuelve el hash guardado sin llamar a getHash', async () => {
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    await expect(a.begin(begin())).resolves.toEqual({ hash: HASH.toString('hex') });
    expect(client.getHash).not.toHaveBeenCalled();
    expect(client.createProcess).not.toHaveBeenCalled();
  });

  it('otro certificado con un BEGUN vigente lanza 409 MULTILATERAL_CERTIFICATE_CHANGED y no llama al servicio', async () => {
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    await expect(a.begin(begin({ certificatePem: other.certificatePem }))).rejects.toMatchObject({
      status: 409,
      response: { error: 'MULTILATERAL_CERTIFICATE_CHANGED' },
    });
    expect(client.getHash).not.toHaveBeenCalled();
  });

  it('un BEGUN caducado (más de 15 minutos) se reemplaza, incluso con otro certificado', async () => {
    const stale = new Date(Date.now() - TTL_MS - 1000);
    const { adapter: a, client, ledger } = adapter(fakeClient(), memoryLedger({ begun: { begunAt: stale } }));
    await a.begin(begin({ certificatePem: other.certificatePem }));
    expect(client.getHash).toHaveBeenCalledTimes(1);
    expect(client.getHash).toHaveBeenCalledWith('ml-9', new X509Certificate(other.certificatePem).raw);
    expect(ledger.recordBegun).toHaveBeenCalled();
  });
});

describe('MultilateralSignerAdapter.sign', () => {
  it('sin haber pedido el hash lanza 409 MULTILATERAL_NOT_BEGUN y no llama al servicio', async () => {
    const { adapter: a, client } = adapter();
    await expect(a.sign(sign())).rejects.toMatchObject({ status: 409, response: { error: 'MULTILATERAL_NOT_BEGUN' } });
    expect(client.registerSignature).not.toHaveBeenCalled();
  });

  it('con el hash caducado lanza 409 MULTILATERAL_HASH_STALE', async () => {
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ begun: { begunAt: new Date(Date.now() - TTL_MS - 1000) } }));
    await expect(a.sign(sign())).rejects.toMatchObject({ status: 409, response: { error: 'MULTILATERAL_HASH_STALE' } });
    expect(client.registerSignature).not.toHaveBeenCalled();
  });

  it('sin PKCS#7 y sin firma registrada lanza 400 MULTILATERAL_PKCS7_REQUIRED', async () => {
    const { adapter: a } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    await expect(a.sign(sign({ multilateral: {} }))).rejects.toMatchObject({ status: 400, response: { error: 'MULTILATERAL_PKCS7_REQUIRED' } });
  });

  it('un PKCS#7 firmado sobre otro hash lanza 400 INVALID_SIGNATURE antes de llamar al servicio', async () => {
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    const wrongHash = pkcs7For({ hash: Buffer.from('11'.repeat(32), 'hex') });
    await expect(a.sign(sign({ multilateral: { pkcs7: wrongHash } }))).rejects.toMatchObject({ status: 400, response: { error: 'INVALID_SIGNATURE' } });
    expect(client.registerSignature).not.toHaveBeenCalled();
  });

  it('un PKCS#7 firmado con la llave de otra persona lanza 400 INVALID_SIGNATURE', async () => {
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    const forged = pkcs7For({ privateKeyPem: other.privateKeyPem });
    await expect(a.sign(sign({ multilateral: { pkcs7: forged } }))).rejects.toMatchObject({ status: 400, response: { error: 'INVALID_SIGNATURE' } });
    expect(client.registerSignature).not.toHaveBeenCalled();
  });

  it('un PKCS#7 válido se registra con el serial en hexadecimal y se anota como REGISTERED', async () => {
    const pkcs7 = pkcs7For();
    const { adapter: a, client, ledger } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    const result = await a.sign(sign({ multilateral: { pkcs7 } }));
    expect(client.registerSignature).toHaveBeenCalledWith('ml-9', { serial: '01A2B3C4D5', pkcs7, name: 'Firma.pdf' });
    expect(ledger.recordRegistered).toHaveBeenCalledWith(
      expect.objectContaining({ signatureRequestId: 'sr-1', signerId: 'maria', processId: 'ml-9', pkcs7: pkcs7.toString('base64'), signatureHash: createHash('sha256').update(pkcs7).digest('hex') }),
    );
    expect(result).toMatchObject({ provider: 'seguridata-multilateral', multilateralProcessId: 'ml-9', signatureHash: createHash('sha256').update(pkcs7).digest('hex') });
    expect(result.certificate?.subject).toContain('Firmante de Prueba');
    expect(result.pending).toBeFalsy();
  });

  it('si el servicio rechaza el registro lanza 409 MULTILATERAL_HASH_STALE y no anota la firma', async () => {
    const client = fakeClient({ registerSignature: vi.fn(async () => { throw new BadGatewayException({ error: 'MULTILATERAL_REJECTED' }); }) });
    const { adapter: a, ledger } = adapter(client, memoryLedger({ begun: {} }));
    await expect(a.sign(sign())).rejects.toMatchObject({ status: 409, response: { error: 'MULTILATERAL_HASH_STALE' } });
    expect(ledger.recordRegistered).not.toHaveBeenCalled();
    // El BEGUN se descarta: el reintento desde begin debe pedir un hash NUEVO, no reutilizar el rechazado.
    expect(ledger.discardBegun).toHaveBeenCalledWith('sr-1', 'maria', 'seguridata');
    expect(await ledger.begun()).toBeNull();
  });

  it('si el servicio no está disponible propaga ese error tal cual', async () => {
    const client = fakeClient({ registerSignature: vi.fn(async () => { throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' }); }) });
    await expect(adapter(client, memoryLedger({ begun: {} })).adapter.sign(sign())).rejects.toMatchObject({ response: { error: 'MULTILATERAL_UNAVAILABLE' } });
  });

  it('el proceso ya cerrado lanza 409 y no registra', async () => {
    const client = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const })) });
    await expect(adapter(client, memoryLedger({ begun: {} })).adapter.sign(sign())).rejects.toMatchObject({ status: 409, response: { error: 'MULTILATERAL_PROCESS_CLOSED' } });
    expect(client.registerSignature).not.toHaveBeenCalled();
  });

  it('si no es el último firmante no finaliza; si lo es, devuelve el PDF firmado', async () => {
    const mid = adapter(fakeClient(), memoryLedger({ begun: {} }));
    await mid.adapter.sign(sign({ isLastSigner: false }));
    expect(mid.client.finalize).not.toHaveBeenCalled();

    const last = adapter(fakeClient(), memoryLedger({ begun: {} }));
    const result = await last.adapter.sign(sign({ isLastSigner: true }));
    expect(last.client.finalize).toHaveBeenCalledWith('ml-9');
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
  });

  it('una constancia NOM-151 que no sella el PDF no se guarda, pero la firma se completa', async () => {
    const client = fakeClient({ finalize: vi.fn(async () => ({ signedPdf: SIGNED_PDF, nom151: Buffer.from('no es una constancia') })) });
    const result = await adapter(client, memoryLedger({ begun: {} })).adapter.sign(sign({ isLastSigner: true }));
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
    expect(result.pending).toBeFalsy();
    expect(result.proofs).toBeUndefined();
  });

  it('el resultado no contiene llave ni contraseña (el BFF nunca las recibe)', async () => {
    const { adapter: a } = adapter(fakeClient(), memoryLedger({ begun: {} }));
    const text = JSON.stringify(await a.sign(sign()));
    expect(text).not.toContain('PRIVATE KEY');
  });
});

describe('MultilateralSignerAdapter — reintentos y cierre', () => {
  const REGISTERED: RegisteredSignature = {
    processId: 'ml-9',
    signatureHash: 'e'.repeat(64),
    pkcs7: 'UDc=',
    certificate: { serialNumber: '01a2b3', subject: 'CN=María', issuer: 'CN=María', notBefore: 'a', notAfter: 'b' },
  };

  it('con la firma ya registrada retoma sin PKCS#7: no registra otra vez ni pide nada', async () => {
    const { adapter: a, client } = adapter(fakeClient(), memoryLedger({ registered: REGISTERED }));
    const result = await a.sign(sign({ multilateral: {} }));
    expect(client.registerSignature).not.toHaveBeenCalled();
    expect(client.getHash).not.toHaveBeenCalled();
    expect(result.signatureHash).toBe(REGISTERED.signatureHash);
    expect(result.multilateralProcessId).toBe('ml-9');
    expect(result.pending).toBeFalsy();
  });

  it('último firmante ya registrado y proceso ya cerrado: finalize repetido devuelve el PDF, no un 409', async () => {
    const client = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const })) });
    const result = await adapter(client, memoryLedger({ registered: REGISTERED })).adapter.sign(sign({ multilateral: {}, isLastSigner: true }));
    expect(client.finalize).toHaveBeenCalledWith('ml-9');
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
  });

  it('finalize sin PDF: queda pending y no una firma completada', async () => {
    const client = fakeClient({ finalize: vi.fn(async () => ({})) });
    const result = await adapter(client, memoryLedger({ begun: {} })).adapter.sign(sign({ isLastSigner: true }));
    expect(result.pending).toBe(true);
    expect(result.pendingRef).toBe('ml-9');
    expect(result.signedPdf).toBeUndefined();
  });

  it('finalize falla y el proceso sigue abierto: pending con el proceso como referencia', async () => {
    const client = fakeClient({ finalize: vi.fn(async () => { throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' }); }) });
    const result = await adapter(client, memoryLedger({ begun: {} })).adapter.sign(sign({ isLastSigner: true }));
    expect(result.pending).toBe(true);
    expect(result.pendingRef).toBe('ml-9');
  });

  it('reconcile: COMPLETED o PENDING piden el PDF a finalize; sin PDF sigue pending; FAILED falla', async () => {
    const done = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const })) });
    const completed = await adapter(done).adapter.reconcile('ml-1', sign());
    expect(done.finalize).toHaveBeenCalledWith('ml-1');
    expect(completed).toMatchObject({ status: 'completed', signatureHash: createHash('sha256').update(SIGNED_PDF).digest('hex') });

    const open = fakeClient({ status: vi.fn(async () => ({ state: 'PENDING' as const })) });
    expect((await adapter(open).adapter.reconcile('ml-1', sign())).status).toBe('completed');

    const noPdf = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const })), finalize: vi.fn(async () => ({})) });
    expect((await adapter(noPdf).adapter.reconcile('ml-1', sign())).status).toBe('pending');

    const down = fakeClient({ finalize: vi.fn(async () => { throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' }); }) });
    expect((await adapter(down).adapter.reconcile('ml-1', sign())).status).toBe('pending');

    const failed = fakeClient({ status: vi.fn(async () => ({ state: 'FAILED' as const })) });
    expect((await adapter(failed).adapter.reconcile('ml-1', sign())).status).toBe('failed');
    expect(failed.finalize).not.toHaveBeenCalled();
  });

  it('closeForRequest: sin firmas avanzadas registradas no cierra; con firmas entrega el PDF del servicio', async () => {
    const empty = adapter();
    await expect(empty.adapter.closeForRequest('ml-1', 'sr-1', 'seguridata')).resolves.toEqual({ skipped: true });
    expect(empty.client.finalize).not.toHaveBeenCalled();

    const registered: RegisteredSignature = { processId: 'ml-1', signatureHash: 'h', pkcs7: 'p', certificate: { serialNumber: '1', subject: 's', issuer: 'i', notBefore: 'a', notAfter: 'b' } };
    const withSignature = adapter(fakeClient(), memoryLedger({ registered }));
    const closed = await withSignature.adapter.closeForRequest('ml-1', 'sr-1', 'seguridata');
    expect(withSignature.client.finalize).toHaveBeenCalledWith('ml-1');
    expect(closed).toMatchObject({ signedPdf: SIGNED_PDF });

    const down = adapter(fakeClient({ finalize: vi.fn(async () => { throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' }); }) }), memoryLedger({ registered }));
    await expect(down.adapter.closeForRequest('ml-1', 'sr-1', 'seguridata')).resolves.toBeUndefined();
  });

  it('reconcile entiende el pendingRef del cierre que dejó un firmante de otro método', async () => {
    const done = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const })) });
    const out = await adapter(done).adapter.reconcile(`${MULTILATERAL_CLOSE_PREFIX}ml-7`, sign({ method: 'ACCEPT' }));
    expect(done.status).toHaveBeenCalledWith('ml-7');
    expect(done.finalize).toHaveBeenCalledWith('ml-7');
    expect(out.status).toBe('completed');
  });

  it('capabilities.configured refleja la configuración del cliente', () => {
    expect(adapter().adapter.capabilities().configured).toBe(true);
    const caps = adapter(fakeClient({ isConfigured: vi.fn(() => false) })).adapter.capabilities();
    expect(caps.configured).toBe(false);
    expect(caps.reason).toBeTruthy();
  });
});
