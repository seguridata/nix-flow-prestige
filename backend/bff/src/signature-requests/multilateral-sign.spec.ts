import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { SignatureMethod } from '@prisma/client';
import { SignatureRequestsService } from './signature-requests.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { SignResult } from '../signing/signer-adapter';

const PASSWORD = 'pw-centinela-no-debe-salir';
const CERT_PEM = '-----BEGIN CERTIFICATE-----\nQ0VSVElGSUNBRE8=\n-----END CERTIFICATE-----\n';
const KEY_PEM = '-----BEGIN ENCRYPTED PRIVATE KEY-----\nTExBVkUtQ0VOVElORUxB\n-----END ENCRYPTED PRIVATE KEY-----\n';
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

const MATERIAL = { certificate: b64(CERT_PEM), privateKey: b64(KEY_PEM), password: PASSWORD };

interface Opts {
  methods?: SignatureMethod[];
  otherSigner?: 'PENDIENTE' | 'FIRMADO';
  processId?: string | null;
  mariaPendingRef?: string | null;
  signResult?: Partial<SignResult>;
  configured?: boolean;
}

function makeService(opts: Opts = {}) {
  const maria = { id: 'row-1', signerId: 'maria', status: 'PENDIENTE', sortOrder: 0, delegatedTo: null, pendingRef: opts.mariaPendingRef ?? null };
  const juan = { id: 'row-2', signerId: 'juan', status: opts.otherSigner ?? 'PENDIENTE', sortOrder: 1, delegatedTo: null, pendingRef: null };
  const request = {
    id: 'sr-1',
    tenantId: 'seguridata',
    status: 'PENDIENTE',
    methods: opts.methods ?? (['MULTILATERAL'] as SignatureMethod[]),
    order: 'PARALELO',
    requirePasskey: false,
    kycPolicy: 'NONE',
    documentId: 'doc-1',
    requestedBy: null as string | null,
    multilateralProcessId: opts.processId ?? null,
    document: {
      hash: createHash('sha256').update('%PDF-1.4').digest('hex'),
      objectKey: 'k',
      enc: {},
      locked: true,
      presentedObjectKey: null,
      tenantId: 'seguridata',
      filename: 'doc.pdf',
    },
    signers: [maria, juan],
  };
  const order: string[] = [];
  // Registra las opciones con que se abre la transacción de firma (tiempo límite).
  const transaction = vi.fn(async (fn: (tx: unknown) => unknown, _options?: { timeout?: number }) => fn(prisma));
  const signatureRequestUpdate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...request, ...data }));
  const documentUpdate = vi.fn(async () => ({}));
  const prisma = {
    signatureRequest: { findUnique: async () => request, findFirst: async () => request, update: signatureRequestUpdate },
    signer: {
      findFirst: async () => null,
      findMany: async () => [{ ...maria, status: 'FIRMADO' }, juan],
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
    document: { update: documentUpdate },
    signatureField: { findFirst: async () => null },
    consentAcceptance: { findUnique: async () => null, create: async () => ({}) },
    envelopeTemplate: { findFirst: async () => ({ order: 'SECUENCIAL', kycPolicy: 'NONE', allowedMethods: ['MULTILATERAL', 'ACCEPT'], requirePasskey: false, slaHours: 72 }) },
    $queryRaw: vi.fn(async () => {
      order.push('lock');
      return [];
    }),
    $transaction: transaction,
  } as unknown as PrismaService;

  const sign = vi.fn(async () => {
    order.push('sign');
    return {
      algorithm: 'SHA256withRSA · PKCS#7 desprendido (firma multilateral)',
      provider: 'seguridata-multilateral',
      // No-hex a propósito: evita pedir un sello RFC 3161 real (red) desde la prueba.
      signatureHash: 'sin-formato-hex',
      certificate: { serialNumber: '01a2b3', subject: 'CN=María', issuer: 'CN=María', notBefore: '', notAfter: '' },
      multilateralProcessId: 'ml-9',
      ...opts.signResult,
    } as SignResult;
  });
  const signing = {
    sign,
    capabilities: vi.fn(() => [{ method: 'MULTILATERAL', configured: opts.configured ?? true }]),
  };
  const storage = {
    getObject: async () => Buffer.from('%PDF-1.4'),
    putObject: vi.fn(async () => ({ objectKey: 'presented/x', enc: {}, sha256: 'h' })),
  };
  const collab = { audit: vi.fn(async () => ({})), notify: vi.fn(async () => ({})) };
  const realtime = { notifyDocumentEvent: vi.fn() };
  const workflow = { signalSigned: vi.fn(async () => undefined) };
  const policy = { resolve: async () => ({ version: 0, allowedMethods: ['MULTILATERAL', 'ACCEPT', 'AUTOGRAFA'], defaultOrder: 'PARALELO', defaultSlaHours: 72 }), enforce: () => ({ order: 'PARALELO', slaHours: 72 }) };
  const svc = new SignatureRequestsService(
    prisma,
    realtime as never,
    undefined as never,
    workflow as never,
    signing as never,
    undefined as never,
    storage as never,
    collab as never,
    undefined as never,
    policy as never,
  );
  return { svc, sign, signing, storage, collab, signatureRequestUpdate, documentUpdate, order, transaction };
}

const body = (extra: Record<string, unknown> = {}) => ({
  signerId: 'maria',
  method: 'MULTILATERAL' as const,
  consentAccepted: true,
  multilateral: MATERIAL,
  ...extra,
});

describe('SignatureRequestsService — creación MULTILATERAL todo o nada', () => {
  const create = (svc: SignatureRequestsService, methods?: SignatureMethod[], templateId?: string) =>
    svc.create({
      documentId: 'doc-1',
      tenantId: 'seguridata',
      methods,
      templateId,
      signers: [{ signerId: 'maria' }],
    });

  it('crear con MULTILATERAL + AUTOGRAFA lanza 400', async () => {
    const { svc } = makeService();
    await expect(create(svc, ['MULTILATERAL', 'AUTOGRAFA'])).rejects.toMatchObject({
      status: 400,
      response: { error: 'MULTILATERAL_EXCLUSIVE' },
    });
  });

  it('crear desde una plantilla que mezcla MULTILATERAL con otro método lanza 400', async () => {
    const { svc } = makeService();
    await expect(create(svc, undefined, 'tpl-1')).rejects.toMatchObject({
      status: 400,
      response: { error: 'MULTILATERAL_EXCLUSIVE' },
    });
  });

  it('guardar una plantilla de sobre que mezcla MULTILATERAL con otro método lanza 400', async () => {
    const { svc } = makeService();
    await expect(
      svc.createTemplate({ tenantId: 'seguridata', name: 'Mixta', allowedMethods: ['MULTILATERAL', 'ACCEPT'] }),
    ).rejects.toMatchObject({ status: 400, response: { error: 'MULTILATERAL_EXCLUSIVE' } });
  });

  it('crear con MULTILATERAL si el servicio no está configurado lanza 400', async () => {
    const { svc } = makeService({ configured: false });
    await expect(create(svc, ['MULTILATERAL'])).rejects.toMatchObject({ status: 400 });
  });
});

describe('SignatureRequestsService.sign — MULTILATERAL', () => {
  it('firmar sin material lanza 400 y no llama al adaptador', async () => {
    const { svc, sign } = makeService();
    await expect(svc.signFromPublicLink('sr-1', body({ multilateral: undefined }))).rejects.toMatchObject({ status: 400 });
    expect(sign).not.toHaveBeenCalled();
  });

  it('decodifica el material a PEM y lo pasa al adaptador junto con el proceso existente', async () => {
    const { svc, sign } = makeService({ processId: 'ml-previo', signResult: { pending: true, pendingRef: 'x' } });
    await svc.signFromPublicLink('sr-1', body());
    const command = (sign.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(command.method).toBe('MULTILATERAL');
    expect(command.multilateral).toEqual({ certificatePem: CERT_PEM, privateKeyPem: KEY_PEM, password: PASSWORD });
    expect(command.multilateralProcessId).toBe('ml-previo');
  });

  it('la transacción de MULTILATERAL aguanta todas las llamadas remotas; los demás métodos conservan el tiempo normal', async () => {
    const multi = makeService({ signResult: { pending: true, pendingRef: 'x' } });
    await multi.svc.signFromPublicLink('sr-1', body());
    // Hasta 6 llamadas remotas de 15 s: 30 s no alcanzan y un rollback dejaría el servicio y Prestige desincronizados.
    expect((multi.transaction.mock.calls[0]![1] as { timeout: number }).timeout).toBeGreaterThanOrEqual(120_000);

    const other = makeService({ methods: ['ACCEPT'], signResult: { pending: true, pendingRef: 'x' } });
    await other.svc.signFromPublicLink('sr-1', { signerId: 'maria', method: 'ACCEPT', consentAccepted: true });
    expect((other.transaction.mock.calls[0]![1] as { timeout: number }).timeout).toBe(30_000);
  });

  it('toma el bloqueo de la fila del documento antes de llamar al adaptador', async () => {
    const { svc, order } = makeService({ signResult: { pending: true, pendingRef: 'x' } });
    await svc.signFromPublicLink('sr-1', body());
    expect(order).toEqual(['lock', 'sign']);
  });

  it('isLastSigner es false si queda otro firmante pendiente y true si los demás ya firmaron', async () => {
    const pending = makeService({ otherSigner: 'PENDIENTE', signResult: { pending: true, pendingRef: 'x' } });
    await pending.svc.signFromPublicLink('sr-1', body());
    expect((pending.sign.mock.calls[0] as unknown as [{ isLastSigner: boolean }])[0].isLastSigner).toBe(false);

    const last = makeService({ otherSigner: 'FIRMADO', signResult: { pending: true, pendingRef: 'x' } });
    await last.svc.signFromPublicLink('sr-1', body());
    expect((last.sign.mock.calls[0] as unknown as [{ isLastSigner: boolean }])[0].isLastSigner).toBe(true);
  });

  it('persiste multilateralProcessId cuando la firma queda pendiente', async () => {
    const { svc, signatureRequestUpdate } = makeService({ signResult: { pending: true, pendingRef: 'ml-9' } });
    await svc.signFromPublicLink('sr-1', body());
    const data = signatureRequestUpdate.mock.calls.map((c) => (c[0] as { data: Record<string, unknown> }).data);
    expect(data.some((d) => d.multilateralProcessId === 'ml-9')).toBe(true);
  });

  it('persiste multilateralProcessId y guarda el PDF firmado como copia presentada', async () => {
    const signedPdf = Buffer.from('%PDF-1.7 firmado');
    const { svc, signatureRequestUpdate, storage, documentUpdate } = makeService({ signResult: { signedPdf } });
    await svc.signFromPublicLink('sr-1', body());
    const data = signatureRequestUpdate.mock.calls.map((c) => (c[0] as { data: Record<string, unknown> }).data);
    expect(data.some((d) => d.multilateralProcessId === 'ml-9')).toBe(true);
    expect(storage.putObject).toHaveBeenCalledWith(expect.objectContaining({ bytes: signedPdf, prefix: 'presented/seguridata' }));
    expect(documentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ presentedObjectKey: 'presented/x' }) }),
    );
  });

  it('el payload de auditoría trae serial, sujeto y proceso, y nunca llave, contraseña ni certificado en base64', async () => {
    const { svc, collab } = makeService();
    await svc.signFromPublicLink('sr-1', body());
    const text = JSON.stringify(collab.audit.mock.calls);
    expect(text).toContain('01a2b3');
    expect(text).toContain('ml-9');
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(MATERIAL.privateKey);
    expect(text).not.toContain(MATERIAL.certificate);
    expect(text).not.toContain('TExBVkUtQ0VOVElORUxB');
  });

  it('un firmante con firma pendiente de cierre no vuelve a invocar al adaptador (no firma dos veces)', async () => {
    const { svc, sign } = makeService({ mariaPendingRef: 'ml-9' });
    await svc.signFromPublicLink('sr-1', body());
    expect(sign).not.toHaveBeenCalled();
  });
});
