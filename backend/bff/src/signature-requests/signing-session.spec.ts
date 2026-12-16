import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SigningSessionService } from './signing-session.service';
import { SignatureRequestsService } from './signature-requests.service';
import { OtpService } from '../ceremony/otp.service';
import { TotpEnrollmentService } from '../ceremony/totp-enrollment.service';
import { memoryTable } from '../ceremony/testing/memory-table';
import { sessionManifestHash } from '../ceremony/passkey-proof';

/**
 * Sesión de firma: passkey y código UNA vez para un lote de solicitudes. Tablas en memoria con la lógica real de
 * `SigningSessionService` y `OtpService`; la passkey (criptografía real) se prueba en `passkey.e2e.spec.ts`.
 */
const PDF = Buffer.from('%PDF-1.4');
const HASH = createHash('sha256').update(PDF).digest('hex');

function request(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    tenantId: 't1',
    status: 'PENDIENTE',
    methods: ['ACCEPT', 'PASSKEY', 'AUTOGRAFA'],
    order: 'PARALELO',
    requirePasskey: true,
    otpChannel: 'EMAIL',
    requireIdScan: false,
    expiresAt: null,
    documentId: `doc-${id}`,
    requestedBy: null,
    document: { id: `doc-${id}`, hash: HASH, filename: `${id}.pdf`, locked: true, objectKey: 'k', enc: {}, presentedObjectKey: null },
    signers: [{ id: `row-${id}`, signerId: 'maria', email: 'maria@ejemplo.mx', name: 'María', status: 'PENDIENTE', sortOrder: 1, delegatedTo: null, methodRule: null, completedMethods: [] }],
    ...over,
  };
}

function setup(requests = [request('sr-1'), request('sr-2')]) {
  const signatureRequest = memoryTable();
  signatureRequest.rows.push(...requests);
  const signingSession = memoryTable({ closedAt: null, passkeyAssertionId: null, passkeyVerifiedAt: null });
  const signerOtpChallenge = memoryTable({ attempts: 0, verifiedAt: null, consumedAt: null, codeHash: null, signingSessionId: null });
  const signerIdCapture = memoryTable();
  const passkeyAssertion = memoryTable();
  const prisma = { signatureRequest, signingSession, signerOtpChallenge, signerIdCapture, passkeyAssertion, totpEnrollment: memoryTable() };
  const sent: { html: string }[] = [];
  const mailer = { enabled: true, send: vi.fn(async (m: { html: string }) => void sent.push(m)) };
  const collab = { audit: vi.fn(async () => ({})) };
  const totp = new TotpEnrollmentService(prisma as never, collab as never);
  const otp = new OtpService(prisma as never, mailer as never, collab as never, totp);
  const passkeys = {
    beginForSession: vi.fn(async () => ({ assertionId: 'as-1', options: { challenge: 'c' } })),
    finish: vi.fn(async () => ({ ok: true })),
    sessionProof: vi.fn(async (p: { items: unknown[]; manifestHash: string }) => ({
      format: 'prestige-passkey-session-bound/v1',
      credentialId: 'cred-abcdefghijkl',
      items: p.items,
      manifestHash: p.manifestHash,
    })),
  };
  const idCapture = {
    capture: vi.fn(async (p: { signatureRequestId: string; signerId: string }) => {
      await signerIdCapture.create({ data: { tenantId: 't1', signatureRequestId: p.signatureRequestId, signerId: p.signerId } });
      return { capturedAt: new Date(), validated: false, frontSha256: 'f', backSha256: 'b' };
    }),
    assertCaptured: vi.fn(async () => undefined),
  };
  const sessions = new SigningSessionService(prisma as never, passkeys as never, otp, totp, idCapture as never, collab as never);
  const codeFromMail = () => /monospace">\s*(\d{6})</.exec(sent.at(-1)!.html)![1]!;

  /** Abre la sesión y deja passkey + código verificados. */
  async function verified(ids = ['sr-1', 'sr-2']) {
    const s = await sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ids });
    passkeyAssertion.rows.push({ id: 'as-1', tenantId: 't1', signerId: 'maria', signingSessionId: s.id });
    await sessions.passkeyFinish(s.id, 't1', 'maria', { assertionId: 'as-1', response: {} as never });
    const code = await sessions.sendOtp(s.id, 't1', 'maria');
    await sessions.verifyOtp(s.id, 't1', 'maria', { code: codeFromMail(), challengeId: code.challengeId });
    return s;
  }
  return { prisma, sessions, otp, passkeys, idCapture, collab, sent, mailer, codeFromMail, verified };
}

const auth = (sid: string, over: Record<string, unknown> = {}) => ({
  signingSessionId: sid,
  tenantId: 't1',
  signerId: 'maria',
  signatureRequestId: 'sr-1',
  documentHash: HASH,
  needPasskey: true,
  otpChannel: 'EMAIL' as const,
  ...over,
});

const prevKey = process.env.STORAGE_MASTER_KEY;
beforeAll(() => {
  process.env.STORAGE_MASTER_KEY = randomBytes(32).toString('base64');
});
afterAll(() => {
  if (prevKey === undefined) delete process.env.STORAGE_MASTER_KEY;
  else process.env.STORAGE_MASTER_KEY = prevKey;
});

describe('SigningSessionService.open', () => {
  it('fija el lote (solicitud + hash) en orden canónico y suma los candados que pide alguna solicitud', async () => {
    const t = setup([request('sr-2', { otpChannel: 'TOTP', requirePasskey: false }), request('sr-1', { requireIdScan: true })]);
    const s = await t.sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-2', 'sr-1', 'sr-2'] });
    expect(s.items.map((i) => i.signatureRequestId)).toEqual(['sr-1', 'sr-2']);
    expect(s.manifestHash).toBe(sessionManifestHash([
      { signatureRequestId: 'sr-1', documentHash: HASH },
      { signatureRequestId: 'sr-2', documentHash: HASH },
    ]));
    expect(s).toMatchObject({ requirePasskey: true, requireIdScan: true, passkeyVerified: false, live: true });
    expect(s.otp.map((o) => o.channel).sort()).toEqual(['EMAIL', 'TOTP']);
    expect(t.collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'SIGNING_SESSION_OPENED', signatureRequestId: 'sr-2' }));
  });

  it('rechaza documentos que no son del firmante, ya firmados, cerrados, sin congelar o fuera de turno', async () => {
    const cases: [Record<string, unknown>, number][] = [
      [{ signers: [{ signerId: 'juan', status: 'PENDIENTE', sortOrder: 0, delegatedTo: null }] }, 403],
      [{ signers: [{ signerId: 'maria', status: 'FIRMADO', sortOrder: 0, delegatedTo: null }] }, 409],
      [{ status: 'COMPLETADA' }, 409],
      [{ document: { id: 'd', hash: HASH, filename: 'x.pdf', locked: false } }, 409],
      [
        {
          order: 'SECUENCIAL',
          signers: [
            { signerId: 'ana', status: 'PENDIENTE', sortOrder: 0, delegatedTo: null },
            { signerId: 'maria', status: 'PENDIENTE', sortOrder: 1, delegatedTo: null },
          ],
        },
        409,
      ],
    ];
    for (const [over, status] of cases) {
      const t = setup([request('sr-1'), request('sr-2', over)]);
      await expect(t.sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-1', 'sr-2'] })).rejects.toMatchObject({ status });
    }
  });

  it('no ve solicitudes de otro tenant', async () => {
    const t = setup();
    await expect(t.sessions.open({ tenantId: 'otro', signerId: 'maria', signatureRequestIds: ['sr-1'] })).rejects.toMatchObject({ status: 404 });
  });
});

describe('SigningSessionService.open: autenticación reciente al empezar, no a la mitad', () => {
  const stale = { stale: true, maxAgeSeconds: 300, authAgeSeconds: 900 };

  it('sin passkey ni código en el lote, una autenticación vieja pide re-login al abrir (403 step_up_required)', async () => {
    const t = setup([request('sr-1', { requirePasskey: false, otpChannel: 'NONE' })]);
    const err = await t.sessions
      .open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-1'], stepUp: stale })
      .catch((e: { getStatus(): number; getResponse(): unknown }) => e);
    expect((err as { getStatus(): number }).getStatus()).toBe(403);
    expect((err as { getResponse(): unknown }).getResponse()).toMatchObject({ error: 'step_up_required', maxAgeSeconds: 300 });
    expect(t.prisma.signingSession.rows).toHaveLength(0);
  });

  it('si el lote exige passkey o código, ese factor basta y la sesión se abre aunque el login sea viejo', async () => {
    for (const over of [{ requirePasskey: true, otpChannel: 'NONE' }, { requirePasskey: false, otpChannel: 'EMAIL' }]) {
      const t = setup([request('sr-1', over)]);
      const s = await t.sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-1'], stepUp: stale });
      expect(s.live).toBe(true);
    }
  });

  it('con autenticación reciente se abre igual que siempre', async () => {
    const t = setup([request('sr-1', { requirePasskey: false, otpChannel: 'NONE' })]);
    const s = await t.sessions.open({
      tenantId: 't1',
      signerId: 'maria',
      signatureRequestIds: ['sr-1'],
      stepUp: { stale: false, maxAgeSeconds: 300, authAgeSeconds: 10 },
    });
    expect(s.live).toBe(true);
  });
});

describe('SigningSessionService: una verificación para todo el lote', () => {
  it('un solo correo y una sola passkey autorizan cada documento del lote, las veces que haga falta', async () => {
    const t = setup();
    const s = await t.verified();
    expect(t.mailer.send).toHaveBeenCalledTimes(1);
    for (const id of ['sr-1', 'sr-2', 'sr-1']) {
      const a = await t.sessions.authorize(auth(s.id, { signatureRequestId: id }));
      expect(a.verifiedBy).toEqual(['PASSKEY', 'OTP:EMAIL']);
      expect(a.proofs.map((p) => p.kind)).toEqual(['PASSKEY_SESSION_BOUND', 'OTP']);
      expect(a.proofs[1]!.data).toMatchObject({ channel: 'EMAIL', signingSessionId: s.id, manifestHash: s.manifestHash });
    }
    const status = await t.sessions.status(s.id, 't1', 'maria');
    expect(status).toMatchObject({ passkeyVerified: true, otp: [{ channel: 'EMAIL', verified: true }] });
  });

  it('el código verificado vale lo que dure la sesión, no 10 minutos', async () => {
    const t = setup();
    const s = await t.verified();
    const row = t.prisma.signerOtpChallenge.rows.find((r) => r.signingSessionId === s.id)!;
    expect((row.expiresAt as Date).getTime()).toBe(new Date(s.expiresAt).getTime());
  });

  it('el código de una sesión no sirve en la firma de un documento suelto', async () => {
    const t = setup();
    const s = await t.verified();
    const row = t.prisma.signerOtpChallenge.rows.find((r) => r.signingSessionId === s.id)!;
    await expect(
      t.otp.consume({ tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria', otpVerificationId: row.id as string, channel: 'EMAIL' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('no autoriza documentos fuera del lote, PDFs cambiados, otro firmante ni otro tenant', async () => {
    const t = setup();
    const s = await t.verified();
    await expect(t.sessions.authorize(auth(s.id, { signatureRequestId: 'sr-9' }))).rejects.toMatchObject({ status: 403 });
    await expect(t.sessions.authorize(auth(s.id, { documentHash: 'f'.repeat(64) }))).rejects.toMatchObject({ status: 409 });
    await expect(t.sessions.authorize(auth(s.id, { signerId: 'juan' }))).rejects.toMatchObject({ status: 404 });
    await expect(t.sessions.authorize(auth(s.id, { tenantId: 'otro' }))).rejects.toMatchObject({ status: 404 });
  });

  it('sin passkey o sin código verificados en la sesión no autoriza', async () => {
    const t = setup();
    const s = await t.sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-1'] });
    await expect(t.sessions.authorize(auth(s.id))).rejects.toMatchObject({ status: 403, response: { error: 'PASSKEY_REQUIRED' } });
    await expect(t.sessions.authorize(auth(s.id, { needPasskey: false }))).rejects.toMatchObject({ status: 403, response: { error: 'OTP_REQUIRED' } });
    await expect(t.sessions.authorize(auth(s.id, { needPasskey: false, otpChannel: 'NONE' }))).resolves.toMatchObject({ verifiedBy: [] });
  });

  it('una sesión vencida o cerrada ya no autoriza y su código queda inservible', async () => {
    const t = setup();
    const s = await t.verified();
    await t.sessions.close(s.id, 't1', 'maria');
    await expect(t.sessions.authorize(auth(s.id))).rejects.toMatchObject({ status: 410 });
    expect(t.prisma.signerOtpChallenge.rows.every((r) => r.consumedAt)).toBe(true);

    const t2 = setup();
    const s2 = await t2.verified();
    t2.prisma.signingSession.rows[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(t2.sessions.authorize(auth(s2.id))).rejects.toMatchObject({ status: 410, response: { error: 'SIGNING_SESSION_EXPIRED' } });
  });

  it('la passkey solo se acepta con una aserción emitida para ESTA sesión', async () => {
    const t = setup();
    const s = await t.sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-1'] });
    t.prisma.passkeyAssertion.rows.push({ id: 'as-x', tenantId: 't1', signerId: 'maria', signingSessionId: 'otra' });
    await expect(t.sessions.passkeyFinish(s.id, 't1', 'maria', { assertionId: 'as-x', response: {} as never })).rejects.toMatchObject({ status: 404 });
    expect(t.passkeys.finish).not.toHaveBeenCalled();
  });

  it('la INE se toma una vez y se guarda en cada solicitud del lote que la pide', async () => {
    const t = setup([request('sr-1', { requireIdScan: true }), request('sr-2', { requireIdScan: true }), request('sr-3')]);
    const s = await t.sessions.open({ tenantId: 't1', signerId: 'maria', signatureRequestIds: ['sr-1', 'sr-2', 'sr-3'] });
    const res = await t.sessions.captureId(s.id, 't1', 'maria', { front: PDF, back: PDF });
    expect(res.documents).toBe(2);
    expect(t.idCapture.capture.mock.calls.map((c) => (c[0] as { signatureRequestId: string }).signatureRequestId).sort()).toEqual(['sr-1', 'sr-2']);
    expect((await t.sessions.status(s.id, 't1', 'maria')).idScanCaptured).toBe(true);
  });
});

describe('SignatureRequestsService.sign con sesión de firma', () => {
  function makeService(t: ReturnType<typeof setup>) {
    const rows = t.prisma.signatureRequest.rows as ReturnType<typeof request>[];
    const find = async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null;
    const prisma = {
      signatureRequest: { findUnique: find, findFirst: find, update: async ({ where }: { where: { id: string } }) => find({ where }) },
      signer: { findFirst: async () => null, updateMany: async () => ({ count: 1 }), update: async () => ({}) },
      signatureField: { findFirst: async () => null },
      consentAcceptance: { findUnique: async () => null, create: async () => ({}) },
      $queryRaw: async () => [],
      $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
    };
    const legacyPasskeys = { consume: vi.fn(), documentBoundProof: vi.fn() };
    const legacyOtp = { consume: vi.fn(), assertUsable: vi.fn() };
    const proofs = { record: vi.fn(async () => ({})) };
    // `pending: true` toma la rama corta (sin post-proceso de COMPLETADA), como en require-passkey.spec.
    const signing = { sign: vi.fn(async () => ({ algorithm: 'x', provider: 'x', signatureHash: 'sin-hex', pending: true, pendingRef: 'p' })) };
    const svc = new SignatureRequestsService(
      prisma as never,
      undefined as never,
      undefined as never,
      undefined as never,
      signing as never,
      undefined as never,
      { getObject: async () => PDF } as never,
      { audit: vi.fn(async () => ({})), notify: vi.fn(async () => ({})) } as never,
      undefined as never,
      undefined as never,
      legacyPasskeys as never,
      undefined as never,
      undefined as never,
      legacyOtp as never,
      t.idCapture as never,
      proofs as never,
      t.sessions,
    );
    return { svc, signing, proofs, legacyPasskeys, legacyOtp };
  }

  it('firma dos documentos con UNA verificación y deja en cada expediente la prueba del lote', async () => {
    const t = setup();
    const s = await t.verified();
    const m = makeService(t);
    for (const id of ['sr-1', 'sr-2']) {
      await m.svc.signFromPublicLink(id, { signerId: 'maria', method: 'ACCEPT', consentAccepted: true, signingSessionId: s.id });
    }
    expect(m.signing.sign).toHaveBeenCalledTimes(2);
    expect(m.signing.sign).toHaveBeenCalledWith(expect.objectContaining({ verifiedBy: ['PASSKEY', 'OTP:EMAIL'], passkeySessionCredentialId: 'cred-abcdefghijkl' }));
    expect(m.legacyPasskeys.consume).not.toHaveBeenCalled();
    expect(m.legacyOtp.consume).not.toHaveBeenCalled();
    const kinds = m.proofs.record.mock.calls.map((c) => [(c[1] as { signatureRequestId: string }).signatureRequestId, (c[1] as { kind: string }).kind]);
    expect(kinds).toEqual([
      ['sr-1', 'PASSKEY_SESSION_BOUND'],
      ['sr-1', 'OTP'],
      ['sr-2', 'PASSKEY_SESSION_BOUND'],
      ['sr-2', 'OTP'],
    ]);
    expect(t.mailer.send).toHaveBeenCalledTimes(1);
  });

  it('con el método PASSKEY la passkey de la sesión es la firma, no una verificación previa', async () => {
    const t = setup();
    const s = await t.verified();
    const m = makeService(t);
    await m.svc.signFromPublicLink('sr-1', { signerId: 'maria', method: 'PASSKEY', consentAccepted: true, signingSessionId: s.id });
    expect(m.signing.sign).toHaveBeenCalledWith(expect.objectContaining({ method: 'PASSKEY', verifiedBy: ['OTP:EMAIL'], passkeySessionCredentialId: 'cred-abcdefghijkl' }));
  });

  it('no firma un documento que no está en la sesión', async () => {
    const t = setup([request('sr-1'), request('sr-2'), request('sr-3')]);
    const s = await t.verified(['sr-1', 'sr-2']);
    const m = makeService(t);
    await expect(
      m.svc.signFromPublicLink('sr-3', { signerId: 'maria', method: 'ACCEPT', consentAccepted: true, signingSessionId: s.id }),
    ).rejects.toMatchObject({ status: 403 });
    expect(m.signing.sign).not.toHaveBeenCalled();
  });
});
