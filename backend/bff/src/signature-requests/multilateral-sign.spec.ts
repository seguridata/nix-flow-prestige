import { createHash } from 'node:crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { SignatureMethod } from '@prisma/client';
import { SignatureRequestsService } from './signature-requests.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { SignResult } from '../signing/signer-adapter';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const PKCS7 = Buffer.from('pkcs7-del-navegador');
const CERT_PEM = '-----BEGIN CERTIFICATE-----\nQ0VSVElGSUNBRE8=\n-----END CERTIFICATE-----\n';
const PDF = Buffer.from('%PDF-1.4');

interface Opts {
  methods?: SignatureMethod[];
  otherSigner?: 'PENDIENTE' | 'FIRMADO';
  order?: 'SECUENCIAL' | 'PARALELO';
  processId?: string | null;
  mariaStatus?: string;
  mariaPendingRef?: string | null;
  locked?: boolean;
  status?: string;
  presented?: boolean;
  signResult?: Partial<SignResult>;
  beginResult?: unknown;
  configured?: boolean;
  requirePasskey?: boolean;
  otpChannel?: 'NONE' | 'EMAIL' | 'TOTP';
  /** ¿`assertUsable` de OTP acepta la verificación? */
  otpUsable?: boolean;
  /** ¿`assertUsable` de passkey acepta la aserción? */
  passkeyUsable?: boolean;
  /** ¿Ya hay una aceptación del consentimiento vigente? */
  consentOnFile?: boolean;
  mariaRule?: SignatureMethod[][] | null;
  juanRule?: SignatureMethod[][] | null;
  /** Métodos de la plantilla de sobre. */
  templateMethods?: SignatureMethod[];
  /** Respuesta del cierre remoto al terminar la solicitud con otro método. */
  closeResult?: unknown;
}

function makeService(opts: Opts = {}) {
  const maria = { id: 'row-1', signerId: 'maria', name: 'María', email: 'maria@ejemplo.mx', status: opts.mariaStatus ?? 'PENDIENTE', sortOrder: 1, delegatedTo: null, pendingRef: opts.mariaPendingRef ?? null, methodRule: opts.mariaRule ?? null, completedMethods: [] as SignatureMethod[] };
  const juan = { id: 'row-2', signerId: 'juan', name: 'Juan', status: opts.otherSigner ?? 'PENDIENTE', sortOrder: 0, delegatedTo: null, pendingRef: null, methodRule: opts.juanRule ?? null, completedMethods: [] as SignatureMethod[] };
  const request = {
    id: 'sr-1',
    tenantId: 'seguridata',
    status: opts.status ?? 'PENDIENTE',
    methods: opts.methods ?? (['MULTILATERAL'] as SignatureMethod[]),
    order: opts.order ?? 'PARALELO',
    expiresAt: null as Date | null,
    requirePasskey: opts.requirePasskey ?? false,
    otpChannel: opts.otpChannel ?? 'NONE',
    requireIdScan: false,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    documentId: 'doc-1',
    requestedBy: null as string | null,
    multilateralProcessId: opts.processId ?? null,
    document: {
      hash: createHash('sha256').update(PDF).digest('hex'),
      objectKey: 'k',
      enc: {},
      locked: opts.locked ?? true,
      presentedObjectKey: opts.presented ? 'presented/k' : null,
      presentedEnc: {},
      tenantId: 'seguridata',
      filename: 'doc.pdf',
    },
    signers: [maria, juan],
  };
  const order: string[] = [];
  const transaction = vi.fn(async (fn: (tx: unknown) => unknown, _options?: { timeout?: number }) => fn(prisma));
  const signatureRequestUpdate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...request, ...data }));
  const documentUpdate = vi.fn(async () => ({}));
  const signerUpdate = vi.fn(async (_args: { where: unknown; data: Record<string, unknown> }) => ({}));
  const templateCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'tpl-new', ...data }));
  const prisma = {
    signatureRequest: { findUnique: async () => request, findFirst: async () => request, update: signatureRequestUpdate },
    signer: {
      findFirst: async () => null,
      findMany: async () => [{ ...maria, status: 'FIRMADO' }, juan],
      updateMany: async () => ({ count: 1 }),
      update: signerUpdate,
    },
    document: { update: documentUpdate },
    signatureField: { findFirst: async () => null },
    consentAcceptance: { findUnique: async () => (opts.consentOnFile ? { id: 'consent-1' } : null), create: async () => ({}) },
    envelopeTemplate: {
      findFirst: async () => ({ order: 'SECUENCIAL', otpChannel: 'NONE', requireIdScan: false, allowedMethods: opts.templateMethods ?? ['MULTILATERAL', 'DIGITAL'], requirePasskey: false, slaHours: 72 }),
      create: templateCreate,
    },
    $queryRaw: vi.fn(async () => {
      order.push('lock');
      return [];
    }),
    $transaction: transaction,
  } as unknown as PrismaService;

  const sign = vi.fn(async () => {
    order.push('sign');
    return {
      algorithm: 'SHA256withRSA · PKCS#7 desprendido (firma avanzada)',
      provider: 'seguridata-multilateral',
      // No-hex a propósito: evita pedir un sello RFC 3161 real (red) desde la prueba.
      signatureHash: 'sin-formato-hex',
      certificate: { serialNumber: '01a2b3', subject: 'CN=María', issuer: 'CN=María', notBefore: '', notAfter: '' },
      multilateralProcessId: 'ml-9',
      ...opts.signResult,
    } as SignResult;
  });
  const multilateralBegin = vi.fn(async (_command: Record<string, unknown>) => opts.beginResult ?? { hash: 'ab'.repeat(32) });
  const multilateralClose = vi.fn(async (..._args: unknown[]) =>
    'closeResult' in opts ? opts.closeResult : { signedPdf: Buffer.from('%PDF-final-del-servicio'), proofs: [{ kind: 'NOM151_CONSTANCIA', data: { processId: 'ml-9' } }] },
  );
  const signing = {
    sign,
    multilateralBegin,
    multilateralClose,
    capabilities: vi.fn(() => [{ method: 'MULTILATERAL', configured: opts.configured ?? true }]),
  };
  const passkeys = {
    consume: vi.fn(async () => ({ credentialId: 'cred' })),
    assertUsable: vi.fn(async () => {
      if (opts.passkeyUsable === false) throw new ConflictException({ error: 'PASSKEY_ASSERTION_INVALID' });
    }),
  };
  const otp = {
    consume: vi.fn(async () => undefined),
    assertUsable: vi.fn(async () => {
      if (opts.otpUsable === false) throw new ForbiddenException({ error: 'OTP_REQUIRED' });
    }),
  };
  const getObject = vi.fn(async () => PDF);
  const storage = { getObject, putObject: vi.fn(async () => ({ objectKey: 'presented/x', enc: {}, sha256: 'h' })) };
  const collab = { audit: vi.fn(async () => ({})), notify: vi.fn(async () => ({})) };
  const realtime = { notifyDocumentEvent: vi.fn() };
  const workflow = { signalSigned: vi.fn(async () => undefined) };
  const proofs = { record: vi.fn(async (..._args: unknown[]) => undefined) };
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
    passkeys as never,
    undefined as never,
    undefined as never,
    otp as never,
    { assertCaptured: vi.fn() } as never,
    proofs as never,
  );
  return { svc, otp, passkeys, sign, signing, multilateralBegin, multilateralClose, getObject, storage, collab, signatureRequestUpdate, documentUpdate, signerUpdate, templateCreate, proofs, order, transaction };
}

const body = (extra: Record<string, unknown> = {}) => ({
  signerId: 'maria',
  method: 'MULTILATERAL' as const,
  consentAccepted: true,
  multilateral: { pkcs7: PKCS7.toString('base64') },
  ...extra,
});

describe('SignatureRequestsService — creación con firma avanzada combinada', () => {
  const create = (svc: SignatureRequestsService, methods?: SignatureMethod[], templateId?: string) =>
    svc.create({ documentId: 'doc-1', tenantId: 'seguridata', methods, templateId, signers: [{ signerId: 'maria' }] });

  it('crear con MULTILATERAL + DIGITAL lanza 400: el PDF final del servicio invalida el PAdES', async () => {
    const { svc } = makeService();
    await expect(create(svc, ['MULTILATERAL', 'DIGITAL'])).rejects.toMatchObject({ status: 400, response: { error: 'MULTILATERAL_WITH_PADES' } });
    await expect(create(svc, ['MULTILATERAL', 'ACCEPT', 'CERTIFICADO_UNICO'])).rejects.toMatchObject({
      status: 400,
      response: { error: 'MULTILATERAL_WITH_PADES', incompatible: ['CERTIFICADO_UNICO'] },
    });
  });

  it('crear desde una plantilla que mezcla MULTILATERAL con DIGITAL lanza 400', async () => {
    const { svc } = makeService();
    await expect(create(svc, undefined, 'tpl-1')).rejects.toMatchObject({ status: 400, response: { error: 'MULTILATERAL_WITH_PADES' } });
  });

  it('una plantilla de sobre con firma avanzada + aceptar o autógrafa se guarda; con DIGITAL no', async () => {
    const { svc, templateCreate } = makeService();
    await expect(svc.createTemplate({ tenantId: 'seguridata', name: 'Mixta', allowedMethods: ['MULTILATERAL', 'ACCEPT', 'AUTOGRAFA'] })).resolves.toBeDefined();
    expect(templateCreate).toHaveBeenCalled();
    await expect(svc.createTemplate({ tenantId: 'seguridata', name: 'Con PAdES', allowedMethods: ['MULTILATERAL', 'DIGITAL'] })).rejects.toMatchObject({
      status: 400,
      response: { error: 'MULTILATERAL_WITH_PADES' },
    });
  });

  it('crear con MULTILATERAL si el servicio no está configurado lanza 400', async () => {
    const { svc } = makeService({ configured: false });
    await expect(create(svc, ['MULTILATERAL'])).rejects.toMatchObject({ status: 400 });
  });
});

describe('SignatureRequestsService.sign — MULTILATERAL', () => {
  it('decodifica el PKCS#7 y lo pasa al adaptador; nunca recibe llave ni contraseña', async () => {
    const { svc, sign } = makeService({ processId: 'ml-previo', signResult: { pending: true, pendingRef: 'x' } });
    await svc.signFromPublicLink('sr-1', body());
    const command = (sign.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(command.method).toBe('MULTILATERAL');
    expect((command.multilateral as { pkcs7: Buffer }).pkcs7.equals(PKCS7)).toBe(true);
    expect(JSON.stringify(Object.keys(command))).not.toMatch(/privateKey|password|certificatePem/i);
  });

  it('sin PKCS#7 también llama al adaptador: puede retomar una firma ya registrada', async () => {
    const { svc, sign } = makeService({ signResult: { pending: true, pendingRef: 'x' } });
    await svc.signFromPublicLink('sr-1', body({ multilateral: undefined }));
    const command = (sign.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect((command.multilateral as { pkcs7?: Buffer }).pkcs7).toBeUndefined();
  });

  it('la transacción de MULTILATERAL aguanta todas las llamadas remotas; los demás métodos conservan el tiempo normal', async () => {
    const multi = makeService({ signResult: { pending: true, pendingRef: 'x' } });
    await multi.svc.signFromPublicLink('sr-1', body());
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
    expect(documentUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ presentedObjectKey: 'presented/x' }) }));
  });

  it('el payload de auditoría trae serial, sujeto y proceso, y no el PKCS#7', async () => {
    const { svc, collab } = makeService();
    await svc.signFromPublicLink('sr-1', body());
    const text = JSON.stringify(collab.audit.mock.calls);
    expect(text).toContain('01a2b3');
    expect(text).toContain('ml-9');
    expect(text).not.toContain(PKCS7.toString('base64'));
  });

  it('un firmante con firma pendiente de cierre no vuelve a invocar al adaptador (no firma dos veces)', async () => {
    const { svc, sign } = makeService({ mariaPendingRef: 'ml-9' });
    await svc.signFromPublicLink('sr-1', body());
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('SignatureRequestsService.sign — firma avanzada combinada con otros métodos', () => {
  const accept = { signerId: 'maria', method: 'ACCEPT' as const, consentAccepted: true };
  const acceptResult = { algorithm: 'ACCEPT', provider: 'prestige', signatureHash: 'sin-formato-hex', multilateralProcessId: undefined, certificate: undefined };

  it('quien termina la solicitud con ACEPTAR cierra el proceso remoto y el PDF del servicio queda como documento firmado', async () => {
    const { svc, multilateralClose, storage, documentUpdate, proofs } = makeService({
      methods: ['MULTILATERAL', 'ACCEPT'],
      processId: 'ml-9',
      otherSigner: 'FIRMADO',
      signResult: acceptResult,
    });
    await svc.signFromPublicLink('sr-1', accept);
    expect(multilateralClose).toHaveBeenCalledWith('ml-9', 'sr-1', 'seguridata');
    expect(storage.putObject).toHaveBeenCalledWith(expect.objectContaining({ bytes: Buffer.from('%PDF-final-del-servicio') }));
    expect(documentUpdate).toHaveBeenCalled();
    expect(proofs.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'NOM151_CONSTANCIA' }));
  });

  it('si el servicio aún no entrega el PDF, el firmante queda pendiente del cierre con su paso ya cumplido', async () => {
    const { svc, signerUpdate, storage } = makeService({
      methods: ['MULTILATERAL', 'ACCEPT'],
      processId: 'ml-9',
      otherSigner: 'FIRMADO',
      signResult: acceptResult,
      closeResult: undefined,
    });
    await svc.signFromPublicLink('sr-1', accept);
    const data = signerUpdate.mock.calls.map((c) => c[0].data);
    expect(data).toContainEqual(
      expect.objectContaining({ status: 'PENDIENTE', pendingRef: 'multilateral-close:ml-9', completedMethods: ['ACCEPT'] }),
    );
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('sin firmas avanzadas registradas el proceso no se cierra y el PDF propio no se reemplaza', async () => {
    const { svc, storage, signerUpdate } = makeService({
      methods: ['MULTILATERAL', 'ACCEPT'],
      processId: 'ml-9',
      otherSigner: 'FIRMADO',
      signResult: acceptResult,
      closeResult: { skipped: true },
    });
    await svc.signFromPublicLink('sr-1', accept);
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(signerUpdate.mock.calls.map((c) => c[0].data)).toContainEqual(expect.objectContaining({ status: 'FIRMADO' }));
  });

  it('si queda otro firmante pendiente, ACEPTAR no cierra el proceso remoto', async () => {
    const { svc, multilateralClose } = makeService({ methods: ['MULTILATERAL', 'ACCEPT'], processId: 'ml-9', signResult: acceptResult });
    await svc.signFromPublicLink('sr-1', accept);
    expect(multilateralClose).not.toHaveBeenCalled();
  });

  it('isLastSigner es false si al firmante aún le falta otro paso de su regla', async () => {
    const { svc, sign } = makeService({
      methods: ['MULTILATERAL', 'ACCEPT'],
      mariaRule: [['MULTILATERAL'], ['ACCEPT']],
      otherSigner: 'FIRMADO',
      signResult: { pending: true, pendingRef: 'x' },
    });
    await svc.signFromPublicLink('sr-1', body());
    expect((sign.mock.calls[0] as unknown as [{ isLastSigner: boolean }])[0].isLastSigner).toBe(false);
  });

  it('con el proceso remoto abierto ya no se permite la autógrafa (no quedaría en el PDF final)', async () => {
    const { svc, sign } = makeService({ methods: ['MULTILATERAL', 'AUTOGRAFA'], processId: 'ml-9' });
    await expect(svc.signFromPublicLink('sr-1', { signerId: 'maria', method: 'AUTOGRAFA', consentAccepted: true })).rejects.toMatchObject({
      status: 409,
      response: { error: 'METHOD_NOT_ALLOWED_AFTER_SIGNATURE', allowedMethods: ['MULTILATERAL'] },
    });
    expect(sign).not.toHaveBeenCalled();
  });

  it('una firma asíncrona que termina la solicitud espera el PDF final del servicio antes de cerrarse', async () => {
    const waiting = makeService({ methods: ['MULTILATERAL', 'BIOMETRICA'], processId: 'ml-9', otherSigner: 'FIRMADO', mariaPendingRef: 'bio-1', closeResult: undefined });
    await waiting.svc.finalizePending('sr-1', 'maria', { status: 'completed', signatureHash: 'sin-formato-hex' }, 'seguridata');
    expect(waiting.multilateralClose).toHaveBeenCalledWith('ml-9', 'sr-1', 'seguridata');
    expect(waiting.signerUpdate).not.toHaveBeenCalled();

    const done = makeService({ methods: ['MULTILATERAL', 'BIOMETRICA'], processId: 'ml-9', otherSigner: 'FIRMADO', mariaPendingRef: 'bio-1' });
    await done.svc.finalizePending('sr-1', 'maria', { status: 'completed', signatureHash: 'sin-formato-hex' }, 'seguridata');
    expect(done.storage.putObject).toHaveBeenCalledWith(expect.objectContaining({ bytes: Buffer.from('%PDF-final-del-servicio') }));
    expect(done.signerUpdate.mock.calls.map((c) => c[0].data)).toContainEqual(expect.objectContaining({ status: 'FIRMADO' }));
  });

  it('el cierre pendiente de la propia firma avanzada no vuelve a cerrar el proceso desde la reconciliación', async () => {
    const { svc, multilateralClose } = makeService({ processId: 'ml-9', otherSigner: 'FIRMADO', mariaPendingRef: 'ml-9' });
    await svc.finalizePending('sr-1', 'maria', { status: 'completed', signedPdf: Buffer.from('%PDF'), signatureHash: 'x' }, 'seguridata');
    expect(multilateralClose).not.toHaveBeenCalled();
  });
});

describe('SignatureRequestsService.beginMultilateral', () => {
  const begin = (svc: SignatureRequestsService, over: Record<string, unknown> = {}) =>
    svc.beginMultilateral('sr-1', { signerId: 'maria', certificate: b64(CERT_PEM), consentAccepted: true, ...over }, 'seguridata');

  it('sin consentimiento (ni aceptado ahora ni previo) no pide el hash al servicio', async () => {
    const { svc, multilateralBegin } = makeService();
    await expect(begin(svc, { consentAccepted: undefined })).rejects.toMatchObject({ status: 400 });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('con un consentimiento aceptado antes el begin sigue sin volver a aceptarlo', async () => {
    const { svc, multilateralBegin } = makeService({ consentOnFile: true });
    await expect(begin(svc, { consentAccepted: undefined })).resolves.toEqual({ hash: 'ab'.repeat(32) });
    expect(multilateralBegin).toHaveBeenCalled();
  });

  it('llama al adaptador con el certificado decodificado, el proceso existente y los datos de la solicitud', async () => {
    const { svc, multilateralBegin } = makeService({ processId: 'ml-previo' });
    await expect(begin(svc)).resolves.toEqual({ hash: 'ab'.repeat(32) });
    expect(multilateralBegin).toHaveBeenCalledWith(
      expect.objectContaining({
        signatureRequestId: 'sr-1',
        tenantId: 'seguridata',
        signerId: 'maria',
        documentId: 'doc-1',
        certificatePem: CERT_PEM,
        multilateralProcessId: 'ml-previo',
      }),
    );
  });

  it('devuelve tal cual lo que responde el adaptador (registered)', async () => {
    const { svc } = makeService({ beginResult: { registered: true } });
    await expect(begin(svc)).resolves.toEqual({ registered: true });
  });

  it('el PDF se carga de forma perezosa: solo si el adaptador lo pide (hay que crear el proceso)', async () => {
    const lazy = makeService();
    await begin(lazy.svc);
    expect(lazy.getObject).not.toHaveBeenCalled();

    const eager = makeService();
    eager.multilateralBegin.mockImplementation(async (cmd) => {
      const pdf = await (cmd as { loadPdf: () => Promise<Buffer> }).loadPdf();
      expect(pdf.equals(PDF)).toBe(true);
      return { hash: 'ab'.repeat(32) };
    });
    await begin(eager.svc);
    expect(eager.getObject).toHaveBeenCalled();
  });

  it('exige que la solicitud admita MULTILATERAL y no llama al adaptador si no', async () => {
    const { svc, multilateralBegin } = makeService({ methods: ['ACCEPT'] });
    await expect(begin(svc)).rejects.toMatchObject({ status: 400 });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('rechaza a un firmante que no está en la solicitud (404) o que ya firmó (409)', async () => {
    const stranger = makeService();
    await expect(begin(stranger.svc, { signerId: 'otro' })).rejects.toMatchObject({ status: 404 });
    const signed = makeService({ mariaStatus: 'FIRMADO' });
    await expect(begin(signed.svc)).rejects.toMatchObject({ status: 409 });
    expect(signed.multilateralBegin).not.toHaveBeenCalled();
  });

  it('en orden secuencial no deja pedir el hash antes de su turno', async () => {
    const { svc, multilateralBegin } = makeService({ order: 'SECUENCIAL', otherSigner: 'PENDIENTE' });
    await expect(begin(svc)).rejects.toMatchObject({ status: 400 });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('rechaza una solicitud cerrada y un documento sin congelar', async () => {
    const closed = makeService({ status: 'COMPLETADA' });
    await expect(begin(closed.svc)).rejects.toMatchObject({ status: 409 });
    const unfrozen = makeService({ locked: false });
    await expect(begin(unfrozen.svc)).rejects.toMatchObject({ status: 409, response: { error: 'DOCUMENT_NOT_FROZEN' } });
    expect(unfrozen.multilateralBegin).not.toHaveBeenCalled();
  });

  it('si la solicitud exige passkey, sin aserción no se toca el servicio remoto (403)', async () => {
    const { svc, multilateralBegin, passkeys } = makeService({ requirePasskey: true });
    await expect(begin(svc)).rejects.toMatchObject({ status: 403 });
    expect(passkeys.assertUsable).not.toHaveBeenCalled();
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('con passkey la aserción solo se comprueba (no se gasta) para el firmante, la solicitud y el tenant', async () => {
    const { svc, multilateralBegin, passkeys } = makeService({ requirePasskey: true });
    await expect(begin(svc, { passkeyAssertionId: 'as-1' })).resolves.toEqual({ hash: 'ab'.repeat(32) });
    expect(passkeys.assertUsable).toHaveBeenCalledWith({ assertionId: 'as-1', tenantId: 'seguridata', signatureRequestId: 'sr-1', signerId: 'maria' });
    expect(passkeys.consume).not.toHaveBeenCalled();
    expect(multilateralBegin).toHaveBeenCalled();
  });

  it('una aserción de passkey inválida, gastada o ajena frena el begin', async () => {
    const { svc, multilateralBegin } = makeService({ requirePasskey: true, passkeyUsable: false });
    await expect(begin(svc, { passkeyAssertionId: 'as-1' })).rejects.toMatchObject({ status: 409 });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('sin requirePasskey no se pide la aserción', async () => {
    const { svc, passkeys } = makeService();
    await begin(svc);
    expect(passkeys.assertUsable).not.toHaveBeenCalled();
  });

  it('con OTP exigido y sin verificación válida el begin responde 403 y no llama al servicio', async () => {
    const { svc, multilateralBegin } = makeService({ otpChannel: 'EMAIL', otpUsable: false });
    await expect(begin(svc)).rejects.toMatchObject({ status: 403 });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('con OTP exigido el begin solo comprueba la verificación (no la gasta) y sigue', async () => {
    const { svc, multilateralBegin, otp } = makeService({ otpChannel: 'TOTP' });
    await expect(begin(svc)).resolves.toEqual({ hash: 'ab'.repeat(32) });
    expect(otp.assertUsable).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'seguridata', signatureRequestId: 'sr-1', channel: 'TOTP' }));
    expect(otp.consume).not.toHaveBeenCalled();
    expect(multilateralBegin).toHaveBeenCalled();
  });

  it('sin proceso remoto lo abre con el documento bloqueado; con proceso abierto no hace falta', async () => {
    const fresh = makeService();
    await begin(fresh.svc);
    expect(fresh.order).toEqual(['lock']);
    expect(fresh.transaction).toHaveBeenCalled();

    const open = makeService({ processId: 'ml-previo' });
    await begin(open.svc);
    expect(open.order).toEqual([]);
  });

  it('no abre el proceso mientras otro firmante deba estampar su autógrafa', async () => {
    const { svc, multilateralBegin } = makeService({ methods: ['MULTILATERAL', 'AUTOGRAFA'], juanRule: [['AUTOGRAFA']] });
    await expect(begin(svc)).rejects.toMatchObject({ status: 409, response: { error: 'MULTILATERAL_WAITING_AUTOGRAPH' } });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('quien debe estampar autógrafa y firmar con firma avanzada estampa primero', async () => {
    const { svc, multilateralBegin } = makeService({ methods: ['MULTILATERAL', 'AUTOGRAFA'], mariaRule: [['AUTOGRAFA'], ['MULTILATERAL']] });
    await expect(begin(svc)).rejects.toMatchObject({ status: 409, response: { error: 'VISUAL_STEP_FIRST' } });
    expect(multilateralBegin).not.toHaveBeenCalled();
  });

  it('la cantidad de firmantes que se anuncia al servicio cuenta solo a quienes pueden usar firma avanzada', async () => {
    const { svc, multilateralBegin } = makeService({ methods: ['MULTILATERAL', 'ACCEPT'], juanRule: [['ACCEPT']] });
    await begin(svc);
    expect(multilateralBegin).toHaveBeenCalledWith(expect.objectContaining({ totalSigners: 1 }));
  });

  it('desde el enlace público toma el tenant de la solicitud', async () => {
    // El portal registra el consentimiento (`/consent`) antes de pedir el hash.
    const { svc, multilateralBegin } = makeService({ consentOnFile: true });
    await svc.beginMultilateralFromPublicLink('sr-1', { signerId: 'maria', certificate: b64(CERT_PEM) });
    expect(multilateralBegin).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'seguridata', signerId: 'maria' }));
  });
});
