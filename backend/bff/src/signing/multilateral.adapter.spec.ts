import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { BadGatewayException } from '@nestjs/common';
import { MultilateralSignerAdapter } from './multilateral.adapter';
import type { MultilateralClient } from './multilateral/multilateral.client';
import type { MultilateralLedger, RegisteredSignature } from './multilateral/multilateral.ledger';
import { FIXTURE_PASSWORD, makePemFixture } from './multilateral/pem.fixture';
import type { SignCommand } from './signer-adapter';

const fixture = makePemFixture();
const HASH = Buffer.from('cd'.repeat(32), 'hex');
const PDF = Buffer.from('%PDF-1.7 original');
const SIGNED_PDF = Buffer.from('%PDF-1.7 firmado por todos');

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

function fakeLedger(prior: RegisteredSignature | null = null) {
  const ledger = {
    registered: vi.fn(async () => prior),
    recordProcess: vi.fn(async () => undefined),
    recordRegistered: vi.fn(async () => undefined),
  };
  return ledger as typeof ledger & MultilateralLedger;
}

const PRIOR: RegisteredSignature = {
  processId: 'ml-9',
  signatureHash: 'e'.repeat(64),
  pkcs7: 'UDc=',
  certificate: { serialNumber: '01a2b3', subject: 'CN=María', issuer: 'CN=María', notBefore: 'a', notAfter: 'b' },
};

function command(overrides: Partial<SignCommand> = {}): SignCommand {
  return {
    method: 'MULTILATERAL',
    signerId: 'maria',
    signerName: 'María Prueba',
    documentId: 'doc-1',
    tenantId: 'seguridata',
    signatureRequestId: 'sr-1',
    documentHash: 'a'.repeat(64),
    pdfBytes: PDF,
    isLastSigner: false,
    multilateral: {
      certificatePem: fixture.certificatePem,
      privateKeyPem: fixture.encryptedKeyPem,
      password: FIXTURE_PASSWORD,
    },
    ...overrides,
  };
}

describe('MultilateralSignerAdapter', () => {
  it('sin material lanza 400 y no llama al servicio', async () => {
    const client = fakeClient();
    await expect(new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ multilateral: undefined }))).rejects.toMatchObject({
      status: 400,
    });
    expect(client.createProcess).not.toHaveBeenCalled();
    expect(client.getHash).not.toHaveBeenCalled();
  });

  it('material inválido lanza antes de crear el proceso y de pedir el hash', async () => {
    const client = fakeClient();
    const bad = command({ multilateral: { certificatePem: fixture.certificatePem, privateKeyPem: fixture.encryptedKeyPem, password: 'mal' } });
    await expect(new MultilateralSignerAdapter(client, fakeLedger()).sign(bad)).rejects.toMatchObject({
      response: { error: 'INVALID_SIGNING_MATERIAL' },
    });
    expect(client.createProcess).not.toHaveBeenCalled();
    expect(client.getHash).not.toHaveBeenCalled();
  });

  it('crea el proceso si el comando no trae multilateralProcessId y lo devuelve en el resultado', async () => {
    const client = fakeClient();
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command());
    expect(client.createProcess).toHaveBeenCalledWith('doc-1.pdf', PDF);
    expect(result.multilateralProcessId).toBe('ml-nuevo');
    expect(client.getHash).toHaveBeenCalledWith('ml-nuevo', expect.any(Buffer));
  });

  it('reutiliza el proceso existente sin crear otro', async () => {
    const client = fakeClient();
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ multilateralProcessId: 'ml-previo' }));
    expect(client.createProcess).not.toHaveBeenCalled();
    expect(client.status).toHaveBeenCalledWith('ml-previo');
    expect(result.multilateralProcessId).toBe('ml-previo');
    expect(client.registerSignature).toHaveBeenCalledWith('ml-previo', expect.anything());
  });

  it('no firma sobre un proceso ya finalizado o fallido', async () => {
    for (const state of ['COMPLETED', 'FAILED'] as const) {
      const client = fakeClient({ status: vi.fn(async () => ({ state })) });
      await expect(
        new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ multilateralProcessId: 'ml-previo' })),
      ).rejects.toMatchObject({ status: 409 });
      expect(client.registerSignature).not.toHaveBeenCalled();
    }
  });

  it('registra la firma con el serial decimal del certificado y un PKCS#7 sobre el hash recibido', async () => {
    const client = fakeClient();
    await new MultilateralSignerAdapter(client, fakeLedger()).sign(command());
    const [, input] = client.registerSignature.mock.calls[0] as unknown as [string, { serial: string; pkcs7: Buffer; name: string }];
    expect(input.serial).toBe(BigInt('0x01a2b3c4d5').toString(10));
    expect(input.pkcs7.includes(HASH)).toBe(true);
    expect(input.name).toBe('Firma.pdf');
  });

  it('si no es el último firmante no llama a finalize', async () => {
    const client = fakeClient();
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ isLastSigner: false }));
    expect(client.finalize).not.toHaveBeenCalled();
    expect(result.pending).toBeFalsy();
    expect(result.signedPdf).toBeUndefined();
  });

  it('si es el último llama a finalize y devuelve el PDF firmado', async () => {
    const client = fakeClient();
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ isLastSigner: true }));
    expect(client.finalize).toHaveBeenCalledWith('ml-nuevo');
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
    expect(result.pending).toBeFalsy();
  });

  it('el resultado incluye serial y sujeto y no incluye llave ni contraseña', async () => {
    const client = fakeClient();
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command());
    expect(result.certificate?.serialNumber.toLowerCase()).toBe('01a2b3c4d5');
    expect(result.certificate?.subject).toContain('Firmante de Prueba');
    expect(result.provider).toBe('seguridata-multilateral');
    expect(result.signatureHash).toMatch(/^[0-9a-f]{64}$/);
    const text = JSON.stringify(result);
    expect(text).not.toContain(FIXTURE_PASSWORD);
    expect(text).not.toContain(fixture.encryptedKeyPem.split('\n')[1]!);
  });

  it('si registerSignature falla propaga el error y no devuelve firma', async () => {
    const client = fakeClient({
      registerSignature: vi.fn(async () => {
        throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' });
      }),
    });
    await expect(new MultilateralSignerAdapter(client, fakeLedger()).sign(command())).rejects.toMatchObject({
      response: { error: 'MULTILATERAL_UNAVAILABLE' },
    });
    expect(client.finalize).not.toHaveBeenCalled();
  });

  it('si finalize falla tras registrar la firma devuelve pending con el proceso como referencia', async () => {
    const client = fakeClient({
      finalize: vi.fn(async () => {
        throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' });
      }),
    });
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ isLastSigner: true }));
    expect(result.pending).toBe(true);
    expect(result.pendingRef).toBe('ml-nuevo');
    expect(result.multilateralProcessId).toBe('ml-nuevo');
  });

  it('reconcile: COMPLETED devuelve completed, PENDING reintenta finalize, FAILED devuelve failed', async () => {
    const done = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const, signedPdf: SIGNED_PDF })) });
    const completed = await new MultilateralSignerAdapter(done, fakeLedger()).reconcile('ml-1', command());
    expect(completed.status).toBe('completed');
    expect(completed.signedPdf?.equals(SIGNED_PDF)).toBe(true);
    expect(completed.signatureHash).toBe(createHash('sha256').update(SIGNED_PDF).digest('hex'));

    const waiting = fakeClient({ status: vi.fn(async () => ({ state: 'PENDING' as const })) });
    const retried = await new MultilateralSignerAdapter(waiting, fakeLedger()).reconcile('ml-1', command());
    expect(waiting.finalize).toHaveBeenCalledWith('ml-1');
    expect(retried.status).toBe('completed');

    const stuck = fakeClient({
      status: vi.fn(async () => ({ state: 'PENDING' as const })),
      finalize: vi.fn(async () => {
        throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' });
      }),
    });
    expect((await new MultilateralSignerAdapter(stuck, fakeLedger()).reconcile('ml-1', command())).status).toBe('pending');

    const failed = fakeClient({ status: vi.fn(async () => ({ state: 'FAILED' as const })) });
    expect((await new MultilateralSignerAdapter(failed, fakeLedger()).reconcile('ml-1', command())).status).toBe('failed');
  });

  it('capabilities.configured refleja la configuración del cliente', () => {
    expect(new MultilateralSignerAdapter(fakeClient()).capabilities().configured).toBe(true);
    const off = fakeClient({ isConfigured: vi.fn(() => false) });
    const caps = new MultilateralSignerAdapter(off, fakeLedger()).capabilities();
    expect(caps.configured).toBe(false);
    expect(caps.reason).toBeTruthy();
  });
});

describe('MultilateralSignerAdapter — libro y reintentos', () => {
  it('guarda el proceso en el libro apenas se crea, antes de pedir el hash', async () => {
    const order: string[] = [];
    const client = fakeClient({
      createProcess: vi.fn(async () => (order.push('create'), { processId: 'ml-nuevo' })),
      getHash: vi.fn(async () => (order.push('hash'), HASH)),
    });
    const ledger = fakeLedger();
    ledger.recordProcess.mockImplementation(async () => void order.push('record'));
    await new MultilateralSignerAdapter(client, ledger).sign(command());
    expect(order.slice(0, 3)).toEqual(['create', 'record', 'hash']);
    expect(ledger.recordProcess).toHaveBeenCalledWith('sr-1', 'seguridata', 'ml-nuevo');
  });

  it('guarda la firma registrada (PKCS#7 en base64, hash y certificado) antes de finalizar', async () => {
    const order: string[] = [];
    const client = fakeClient({
      registerSignature: vi.fn(async () => void order.push('register')),
      finalize: vi.fn(async () => (order.push('finalize'), { signedPdf: SIGNED_PDF })),
    });
    const ledger = fakeLedger();
    ledger.recordRegistered.mockImplementation(async () => void order.push('record'));
    await new MultilateralSignerAdapter(client, ledger).sign(command({ isLastSigner: true }));
    expect(order).toEqual(['register', 'record', 'finalize']);
    const sent = (client.registerSignature.mock.calls[0] as unknown as [string, { pkcs7: Buffer }])[1].pkcs7;
    expect(ledger.recordRegistered).toHaveBeenCalledWith(
      expect.objectContaining({
        signatureRequestId: 'sr-1',
        signerId: 'maria',
        processId: 'ml-nuevo',
        pkcs7: sent.toString('base64'),
        signatureHash: createHash('sha256').update(sent).digest('hex'),
        certificate: expect.objectContaining({ serialNumber: expect.any(String) }),
      }),
    );
    expect(JSON.stringify(ledger.recordRegistered.mock.calls)).not.toContain(FIXTURE_PASSWORD);
  });

  it('reintento con la firma ya registrada: no crea proceso, no pide hash y no registra otra vez', async () => {
    const client = fakeClient();
    const result = await new MultilateralSignerAdapter(client, fakeLedger(PRIOR)).sign(command({ isLastSigner: false }));
    expect(client.createProcess).not.toHaveBeenCalled();
    expect(client.getHash).not.toHaveBeenCalled();
    expect(client.registerSignature).not.toHaveBeenCalled();
    expect(client.status).not.toHaveBeenCalled();
    expect(result.multilateralProcessId).toBe('ml-9');
    expect(result.signatureHash).toBe(PRIOR.signatureHash);
    expect(result.certificate?.serialNumber).toBe('01a2b3');
    expect(result.pending).toBeFalsy();
  });

  it('reintento del último firmante con el proceso ya finalizado devuelve el PDF del estado, no un 409', async () => {
    const client = fakeClient({
      finalize: vi.fn(async () => {
        throw new BadGatewayException({ error: 'MULTILATERAL_REJECTED' });
      }),
      status: vi.fn(async () => ({ state: 'COMPLETED' as const, signedPdf: SIGNED_PDF })),
    });
    const result = await new MultilateralSignerAdapter(client, fakeLedger(PRIOR)).sign(command({ isLastSigner: true }));
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
    expect(result.pending).toBeFalsy();
    expect(client.registerSignature).not.toHaveBeenCalled();
  });

  it('reintento del último firmante: si finalize falla y el proceso sigue abierto queda pending', async () => {
    const client = fakeClient({
      finalize: vi.fn(async () => {
        throw new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE' });
      }),
    });
    const result = await new MultilateralSignerAdapter(client, fakeLedger(PRIOR)).sign(command({ isLastSigner: true }));
    expect(result.pending).toBe(true);
    expect(result.pendingRef).toBe('ml-9');
  });

  it('un proceso fallido y sin firma registrada lanza 409 MULTILATERAL_PROCESS_FAILED', async () => {
    const client = fakeClient({ status: vi.fn(async () => ({ state: 'FAILED' as const })) });
    await expect(
      new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ multilateralProcessId: 'ml-previo' })),
    ).rejects.toMatchObject({ status: 409, response: { error: 'MULTILATERAL_PROCESS_FAILED' } });
  });

  it('finalize responde bien pero sin PDF: queda pending y no una firma completada', async () => {
    const client = fakeClient({ finalize: vi.fn(async () => ({})) });
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ isLastSigner: true }));
    expect(result.pending).toBe(true);
    expect(result.pendingRef).toBe('ml-nuevo');
    expect(result.signedPdf).toBeUndefined();
  });

  it('finalize sin PDF pero con el estado ya completado y con PDF: completa con ese PDF', async () => {
    const client = fakeClient({
      finalize: vi.fn(async () => ({})),
      status: vi.fn(async () => ({ state: 'COMPLETED' as const, signedPdf: SIGNED_PDF })),
    });
    const result = await new MultilateralSignerAdapter(client, fakeLedger()).sign(command({ isLastSigner: true }));
    expect(result.pending).toBeFalsy();
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
  });

  it('reconcile: COMPLETED sin PDF sigue pending, y PENDING con finalize sin PDF también', async () => {
    const noPdf = fakeClient({ status: vi.fn(async () => ({ state: 'COMPLETED' as const })) });
    expect((await new MultilateralSignerAdapter(noPdf, fakeLedger()).reconcile('ml-1', command())).status).toBe('pending');

    const open = fakeClient({ status: vi.fn(async () => ({ state: 'PENDING' as const })), finalize: vi.fn(async () => ({})) });
    expect((await new MultilateralSignerAdapter(open, fakeLedger()).reconcile('ml-1', command())).status).toBe('pending');
  });
});
