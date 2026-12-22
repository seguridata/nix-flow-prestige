import { describe, expect, it, vi } from 'vitest';
import { ConflictException, GoneException, NotFoundException } from '@nestjs/common';
import { SignatureRequestsService } from './signature-requests.service';
import { PublicSignController } from './public-sign.controller';

const signer = (over: Record<string, unknown> = {}) => ({
  id: 's1', signerId: 'ext@x.com', name: 'Externa', email: 'ext@x.com', status: 'PENDIENTE', sortOrder: 0, delegatedTo: null, ...over,
});

function setup(over: { request?: Record<string, unknown>; presented?: boolean; seen?: number; queued?: boolean; members?: string[] } = {}) {
  const request = {
    id: 'sr-1', documentId: 'd-1', tenantId: 'acme', status: 'PENDIENTE', order: 'SECUENCIAL', methods: ['ACCEPT'],
    expiresAt: new Date(Date.now() + 3600_000), signers: [signer()], ...over.request,
  };
  const prisma = {
    signatureRequest: { findUnique: vi.fn(async () => request), findFirst: vi.fn(async () => request) },
    document: { findFirst: vi.fn(async () => ({ presentedObjectKey: over.presented ? 'presented/acme/x.pdf' : null })) },
    processAuditEvent: { count: vi.fn(async () => over.seen ?? 0) },
    tenantMembership: { findMany: vi.fn(async () => (over.members ?? []).map((userId) => ({ userId }))) },
  };
  const file = (name: string) => ({ bytes: Buffer.from(name), filename: 'contrato.pdf', mimeType: 'application/pdf', hash: 'h' });
  const documents = { getPresented: vi.fn(async () => file('presentada')), getContent: vi.fn(async () => file('original')) };
  const collab = { audit: vi.fn(async () => undefined) };
  const mail = { resendInvite: vi.fn(async () => over.queued ?? true) };
  const no = undefined as never;
  const svc = new SignatureRequestsService(
    prisma as never, no, no, no, no, no, no, collab as never, mail as never, no, no, documents as never,
    { toId: async (t: string) => t } as never, no, no, no, no, no,
  );
  return { svc, documents, collab, mail };
}

describe('documentForPublicLink: el externo lee el PDF antes de firmar', () => {
  it('entrega la copia de ceremonia si existe y deja constancia de la primera lectura', async () => {
    const { svc, documents, collab } = setup({ presented: true });
    const out = await svc.documentForPublicLink('sr-1', { signerId: 'ext@x.com', ip: '1.2.3.4' });
    expect(out.bytes.toString()).toBe('presentada');
    expect(documents.getPresented).toHaveBeenCalledWith('d-1', 'acme');
    expect(collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'DOCUMENT_VIEWED', actorId: 'ext@x.com' }));
  });

  it('sin copia entrega el original, y releer no repite el evento', async () => {
    const { svc, collab } = setup({ seen: 1 });
    expect((await svc.documentForPublicLink('sr-1', { signerId: 'ext@x.com' })).bytes.toString()).toBe('original');
    expect(collab.audit).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelada', { status: 'RECHAZADA' }],
    ['vencida', { expiresAt: new Date(Date.now() - 1000) }],
    ['ya firmada por esta persona', { signers: [signer({ status: 'FIRMADO' })] }],
  ])('no lo muestra si la solicitud está %s', async (_n, request) => {
    const { svc, documents } = setup({ request });
    await expect(svc.documentForPublicLink('sr-1', { signerId: 'ext@x.com' })).rejects.toBeInstanceOf(GoneException);
    expect(documents.getContent).not.toHaveBeenCalled();
  });

  it('404 si el firmante del enlace no está en la solicitud', async () => {
    await expect(setup().svc.documentForPublicLink('sr-1', { signerId: 'otra@x.com' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('la ruta pública no consume el enlace y no se guarda en caché', async () => {
    const links = { resolve: vi.fn(async () => ({ purpose: 'sign', signatureRequestId: 'sr-1', signerId: 'ext@x.com' })), consume: vi.fn() };
    const prisma = { signatureRequest: { findUnique: vi.fn(async () => ({ tenantId: 'acme' })) } };
    const service = { documentForPublicLink: vi.fn(async () => ({ bytes: Buffer.from('%PDF'), filename: 'contrato ñ.pdf' })) };
    const headers: Record<string, unknown> = {};
    const res = { status: () => res, setHeader: (k: string, v: unknown) => ((headers[k] = v), res), end: vi.fn() };
    const ctrl = new PublicSignController(links as never, service as never, prisma as never, {} as never, {} as never, {} as never, {} as never);
    await ctrl.document('tok', res as never, '1.2.3.4', 'ua');
    expect(service.documentForPublicLink).toHaveBeenCalledWith('sr-1', { signerId: 'ext@x.com', ip: '1.2.3.4', userAgent: 'ua' });
    expect(headers['Cache-Control']).toBe('private, no-store');
    expect(res.end).toHaveBeenCalled();
    expect(links.consume).not.toHaveBeenCalled();
  });
});

describe('resendInvite', () => {
  const by = { signerId: 'ext@x.com', actorId: 'maria' };

  it('manda un enlace nuevo y lo registra', async () => {
    const { svc, mail, collab } = setup();
    await expect(svc.resendInvite('sr-1', by, 'acme')).resolves.toEqual({ sentTo: 'ext@x.com' });
    expect(mail.resendInvite).toHaveBeenCalledWith('sr-1', 'ext@x.com', 'acme', expect.any(Number));
    expect(collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'INVITE_RESENT', actorId: 'maria', payload: { signerId: 'ext@x.com' } }));
  });

  it.each([
    ['cerrada', { status: 'COMPLETADA' }],
    ['vencida', { expiresAt: new Date(0) }],
    ['con la persona ya firmada', { signers: [signer({ status: 'FIRMADO' })] }],
    ['delegada', { signers: [signer({ delegatedTo: 'luis' })] }],
    ['con el turno de otro', { signers: [signer({ id: 's0', signerId: 'antes', sortOrder: 0 }), signer({ sortOrder: 1 })] }],
  ])('409 si la solicitud está %s', async (_n, request) => {
    const { svc, mail } = setup({ request });
    await expect(svc.resendInvite('sr-1', by, 'acme')).rejects.toBeInstanceOf(ConflictException);
    expect(mail.resendInvite).not.toHaveBeenCalled();
  });

  it('dos veces en el mismo minuto: 409 y sin evento', async () => {
    const { svc, collab } = setup({ queued: false });
    await expect(svc.resendInvite('sr-1', by, 'acme')).rejects.toBeInstanceOf(ConflictException);
    expect(collab.audit).not.toHaveBeenCalled();
  });
});

describe('assertExternalsCanSign', () => {
  type Needs = { passkey: boolean; totp: boolean; rules: string[][][] };
  const check = (needs: Partial<Needs>, members: string[] = []) =>
    (setup({ members }).svc as unknown as { assertExternalsCanSign: (t: string, s: unknown[], n: Needs) => Promise<void> }).assertExternalsCanSign(
      'acme', [signer()], { passkey: false, totp: false, rules: [[['ACCEPT']]], ...needs },
    );
  const rejected = { status: 400, response: expect.objectContaining({ error: 'EXTERNAL_SIGNER_CANNOT_COMPLETE' }) };

  it('rechaza exigirle passkey o app autenticadora a un externo', async () => {
    await expect(check({ passkey: true })).rejects.toMatchObject(rejected);
    await expect(check({ totp: true })).rejects.toMatchObject(rejected);
    await expect(check({ rules: [[['ACCEPT'], ['PASSKEY']]] })).rejects.toMatchObject(rejected);
  });

  it('acepta passkey como alternativa, y todo si es miembro', async () => {
    await expect(check({ rules: [[['ACCEPT', 'PASSKEY']]] })).resolves.toBeUndefined();
    await expect(check({ passkey: true, totp: true }, ['ext@x.com'])).resolves.toBeUndefined();
  });
});
