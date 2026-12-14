/**
 * Firmas PASSKEY, AUTÓGRAFA y BIOMETRÍA de punta a punta contra un Postgres REAL con RLS activo y el rol de la app
 * (`prestige_app`, sin BYPASSRLS ni dueño de las tablas). Sin mocks de Prisma: las políticas de la base deciden.
 * También cubre el sello RFC 3161 por evento (TSA local con openssl, sin freetsa) y las carreras que terminan en P2002.
 *
 * Se omite si no hay base de pruebas; mismas variables que `src/prisma/rls.pg.spec.ts`:
 *   RLS_TEST_DATABASE_URL  = URL del rol `prestige_app`
 *   RLS_TEST_OWNER_URL     = URL del dueño (siembra y limpieza; ignora las políticas)
 * NUNCA apuntarlas a una base compartida: la prueba borra lo que siembra (solo sus tenants `rls-firma-*`).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient, type SignatureMethod } from '@prisma/client';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CeremonyProofsService } from '../ceremony/ceremony-proofs.service';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/rls';
import { AutographSignerAdapter } from '../signing/autograph.adapter';
import { BiometricSignerAdapter } from '../signing/biometric.adapter';
import { PasskeySignerAdapter } from '../signing/passkey.adapter';
import { PdfStampService } from '../signing/pdf-stamp.service';
import { SigningRouter } from '../signing/signing.router';
import { startLocalTsa } from '../signing/tsa/local-tsa.fixture';
import { verifyTimestampToken } from '../signing/tsa/rfc3161';
import { PasskeyCeremonyService } from '../webauthn/passkey-ceremony.service';
import { PasskeyRegistrationService } from '../webauthn/passkey-registration.service';
import { TestAuthenticator } from '../webauthn/test-authenticator';
import { WebauthnConfig } from '../webauthn/webauthn.config';
import { SignatureReconcileService } from './signature-reconcile.service';
import { SignatureRequestsService } from './signature-requests.service';
import { SigningSessionService } from './signing-session.service';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);
// Llave del modo sistema (el reconciliador barre como sistema): efímera, registrada como dueño y borrada al final.
const SYSTEM_KEY = randomBytes(32).toString('hex');
const SYSTEM_KEY_LABEL = 'sign-methods.rls.pg.spec';

const A = 'rls-firma-a';
const B = 'rls-firma-b';
const TENANTS = [A, B];

/** Storage en memoria: la prueba es de base de datos, no de cifrado en reposo. */
class MemoryStorage {
  readonly objects = new Map<string, Buffer>();
  async getObject(key: string) {
    const bytes = this.objects.get(key);
    if (!bytes) throw new Error(`objeto ${key} no existe`);
    return bytes;
  }
  async putObject(o: { prefix: string; filename: string; bytes: Buffer }) {
    const objectKey = `${o.prefix}/${randomUUID()}-${o.filename}`;
    this.objects.set(objectKey, o.bytes);
    return { objectKey, enc: { alg: 'none' }, sha256: createHash('sha256').update(o.bytes).digest('hex') };
  }
}

/** Proveedor biométrico falso: responde lo que diga `next` (completed | pending) y luego confirma la operación. */
async function startBiometricProvider() {
  const state = { next: 'completed' as 'completed' | 'pending', operation: 'pending' as 'pending' | 'completed' | 'failed', seen: [] as unknown[] };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url?.startsWith('/sessions/')) {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { signerId: string; documentHash: string };
        state.seen.push(body);
        return res.end(JSON.stringify(state.next === 'pending' ? { status: 'pending', ref: 'op-1', signerId: body.signerId } : { status: 'completed', signerId: body.signerId, documentHash: body.documentHash }));
      }
      if (req.url?.startsWith('/operations/')) return res.end(JSON.stringify({ status: state.operation }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, state, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function tinyPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

/** PNG de 1×1 (el trazo de la autógrafa). */
const STROKE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describe.skipIf(!enabled)('Firmas PASSKEY, AUTÓGRAFA y BIOMETRÍA con RLS activo (Postgres real, rol de la app)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let storage: MemoryStorage;
  let svc: SignatureRequestsService;
  let reconciler: SignatureReconcileService;
  let sessions: SigningSessionService;
  let ceremony: PasskeyCeremonyService;
  let registration: PasskeyRegistrationService;
  let config: WebauthnConfig;
  let tsa: Awaited<ReturnType<typeof startLocalTsa>>;
  let bio: Awaited<ReturnType<typeof startBiometricProvider>>;
  let pdf: Buffer;
  const audit = vi.fn(async () => undefined);
  const previous: Record<string, string | undefined> = {};
  const ENV = ['DATABASE_URL', 'RLS_ENABLED', 'RLS_SYSTEM_KEY', 'TSA_URL', 'BIOMETRIC_PROVIDER_URL', 'BIOMETRIC_API_KEY', 'DYNSIG_ESCROW_PUBLIC_KEY'];

  const cleanup = async () => {
    const requests = await owner.signatureRequest.findMany({ where: { tenantId: { in: TENANTS } }, select: { id: true } });
    const ids = requests.map((r) => r.id);
    await owner.signatureEventTimestamp.deleteMany({ where: { signatureRequestId: { in: ids } } });
    await owner.consentAcceptance.deleteMany({ where: { signatureRequestId: { in: ids } } });
    await owner.signer.deleteMany({ where: { signatureRequestId: { in: ids } } });
    await owner.signatureCeremonyProof.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.passkeyAssertion.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.signingSession.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.passkeyCredential.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.passkeyRegistrationChallenge.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.signatureRequest.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.document.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.case.deleteMany({ where: { tenantId: { in: TENANTS } } });
  };

  /** Siembra (como dueño) un documento congelado y una solicitud con un firmante por cada `signers`. */
  const seed = async (tenantId: string, methods: SignatureMethod[], signers = ['maria']) => {
    const objectKey = `canon/${tenantId}/${randomUUID()}.pdf`;
    storage.objects.set(objectKey, pdf);
    const kase = await owner.case.create({ data: { tenantId, title: 'Expediente RLS' } });
    const document = await owner.document.create({
      data: { caseId: kase.id, tenantId, filename: 'contrato.pdf', hash: createHash('sha256').update(pdf).digest('hex'), locked: true, frozenAt: new Date(), objectKey, enc: {}, sizeBytes: pdf.length },
    });
    const request = await owner.signatureRequest.create({
      data: {
        documentId: document.id,
        tenantId,
        methods,
        order: 'PARALELO',
        status: 'EN_FIRMA',
        requestedBy: 'admin',
        signers: { create: signers.map((signerId, i) => ({ signerId, name: signerId, sortOrder: i })) },
      },
    });
    return { request, document };
  };

  const tsOf = (signatureRequestId: string, signerId = 'maria') =>
    owner.signatureEventTimestamp.findUnique({ where: { signatureRequestId_signerId: { signatureRequestId, signerId } } });

  /** El sello por evento existe, cubre `signatureHash` de la auditoría y la firma CMS del token es válida. */
  const expectValidEventTimestamp = async (signatureRequestId: string, signerId = 'maria') => {
    const row = await tsOf(signatureRequestId, signerId);
    expect(row, 'sello RFC 3161 por evento guardado').not.toBeNull();
    expect(row!.provider).toBe(tsa.url);
    const check = verifyTimestampToken(Buffer.from(row!.token, 'base64'), Buffer.from(row!.signedHash, 'hex'));
    expect(check).toMatchObject({ valid: true, signatureVerified: true });
    return row!;
  };

  beforeAll(async () => {
    for (const k of ENV) previous[k] = process.env[k];
    tsa = await startLocalTsa();
    bio = await startBiometricProvider();
    process.env.DATABASE_URL = APP_URL;
    process.env.RLS_ENABLED = 'true';
    process.env.RLS_SYSTEM_KEY = SYSTEM_KEY;
    process.env.TSA_URL = tsa.url;
    process.env.BIOMETRIC_PROVIDER_URL = bio.url;
    process.env.BIOMETRIC_API_KEY = 'prueba';
    delete process.env.DYNSIG_ESCROW_PUBLIC_KEY;
    app = new PrismaService();
    await app.$connect();
    owner = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
    const keyHash = createHash('sha256').update(SYSTEM_KEY, 'utf8').digest();
    await owner.$executeRaw`INSERT INTO prestige_rls.system_key (key_hash, label) VALUES (${keyHash}, ${SYSTEM_KEY_LABEL}) ON CONFLICT DO NOTHING`;
    pdf = await tinyPdf();
    storage = new MemoryStorage();

    config = new WebauthnConfig();
    const collab = { audit, notify: vi.fn(async () => undefined) };
    ceremony = new PasskeyCeremonyService(app, collab as never, config);
    registration = new PasskeyRegistrationService(app, config);
    const stamp = new PdfStampService();
    const router = new SigningRouter(
      undefined as never,
      new AutographSignerAdapter(stamp),
      new BiometricSignerAdapter(),
      undefined as never,
      new PasskeySignerAdapter(ceremony),
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
    );
    // Sin OTP ni INE en estas solicitudes: el servicio de OTP solo informa disponibilidad.
    sessions = new SigningSessionService(app, ceremony, { emailAvailable: false } as never, undefined as never, undefined as never, collab as never);
    svc = new SignatureRequestsService(
      app,
      { notifyDocumentEvent: vi.fn() } as never,
      { generateForRequest: vi.fn(async () => undefined) } as never,
      { signalSigned: vi.fn(async () => undefined), signalRejected: vi.fn(async () => undefined) } as never,
      router,
      stamp,
      storage as never,
      collab as never,
      { sendCompleted: vi.fn(async () => undefined) } as never,
      undefined as never,
      ceremony,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      new CeremonyProofsService(app),
      sessions,
    );
    reconciler = new SignatureReconcileService(svc, router, storage as never, app);
  });

  afterAll(async () => {
    if (owner) {
      await cleanup();
      await owner.$executeRaw`DELETE FROM prestige_rls.system_key WHERE label = ${SYSTEM_KEY_LABEL}`;
    }
    await app?.$disconnect();
    await owner?.$disconnect();
    await tsa?.close();
    await bio?.close();
    for (const k of ENV) {
      if (previous[k] === undefined) delete process.env[k];
      else process.env[k] = previous[k];
    }
  });

  beforeEach(async () => {
    await cleanup();
    storage.objects.clear();
    audit.mockClear();
    bio.state.next = 'completed';
    bio.state.operation = 'pending';
  });

  /** Alta de una passkey (autenticador software, criptografía real) con el rol de la app y el tenant de la petición. */
  const enroll = (tenantId: string, signerId: string) =>
    runWithTenant(tenantId, async () => {
      const device = new TestAuthenticator();
      const user = { actorId: signerId, tenantId, name: signerId } as never;
      const reg = await registration.beginRegistration(user);
      await registration.finishRegistration(user, device.register({ challenge: reg.challenge, origin: config.origin, rpID: config.rpID }) as never);
      return device;
    });

  /** Alta de passkey y aserción verificada para `signerId`, todo con el rol de la app y el tenant de la petición. */
  const passkeyFor = (tenantId: string, signatureRequestId: string, signerId = 'maria') =>
    runWithTenant(tenantId, async () => {
      const device = await enroll(tenantId, signerId);
      const { assertionId, options } = await ceremony.begin({ tenantId, signatureRequestId, signerId });
      await ceremony.finish({
        assertionId,
        expectedTenantId: tenantId,
        expectedSignerId: signerId,
        response: device.assert({ challenge: options.challenge, origin: config.origin, rpID: config.rpID, signCount: 1 }) as never,
      });
      return assertionId;
    });

  it('PASSKEY (sesión): firma, gasta la aserción, guarda la prueba ligada al documento y el sello por evento', async () => {
    const { request } = await seed(A, ['PASSKEY']);
    const assertionId = await passkeyFor(A, request.id);

    const out = await runWithTenant(A, () =>
      svc.sign(request.id, { signerId: 'maria', method: 'PASSKEY', passkeyAssertionId: assertionId, consentAccepted: true }, undefined, A),
    );
    expect(out).toMatchObject({ status: 'FIRMADO', requestStatus: 'COMPLETADA' });

    const assertion = await owner.passkeyAssertion.findUniqueOrThrow({ where: { id: assertionId } });
    expect(assertion.consumedAt).not.toBeNull();
    const proofs = await owner.signatureCeremonyProof.findMany({ where: { signatureRequestId: request.id } });
    expect(proofs.map((p) => [p.kind, p.tenantId])).toEqual([['PASSKEY_DOCUMENT_BOUND', A]]);
    const ts = await expectValidEventTimestamp(request.id);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'SIGNATURE_APPLIED', payload: expect.objectContaining({ eventTimestamp: expect.objectContaining({ tokenHash: ts.tokenHash }) }) }));

    // La aserción ya gastada no sirve para una segunda firma (otra solicitud del mismo firmante).
    const second = await seed(A, ['PASSKEY']);
    await expect(
      runWithTenant(A, () => svc.sign(second.request.id, { signerId: 'maria', method: 'PASSKEY', passkeyAssertionId: assertionId, consentAccepted: true }, undefined, A)),
    ).rejects.toThrow(/passkey/i);
  });

  it('PASSKEY con sesión de firma: una sola passkey firma el lote y cada documento guarda su prueba y su sello', async () => {
    const one = await seed(A, ['PASSKEY']);
    const two = await seed(A, ['PASSKEY']);
    const device = await enroll(A, 'maria');
    const signed = await runWithTenant(A, async () => {
      const session = await sessions.open({ tenantId: A, signerId: 'maria', signatureRequestIds: [one.request.id, two.request.id] });
      const { assertionId, options } = await sessions.passkeyBegin(session.id, A, 'maria');
      const response = device.assert({ challenge: options.challenge, origin: config.origin, rpID: config.rpID, signCount: 1 });
      await sessions.passkeyFinish(session.id, A, 'maria', { assertionId, response: response as never });
      const outs = [];
      for (const id of [one.request.id, two.request.id]) {
        outs.push(await svc.sign(id, { signerId: 'maria', method: 'PASSKEY', signingSessionId: session.id, consentAccepted: true }, undefined, A));
      }
      return outs;
    });
    expect(signed.map((o) => o.status)).toEqual(['FIRMADO', 'FIRMADO']);
    for (const id of [one.request.id, two.request.id]) {
      const proofs = await owner.signatureCeremonyProof.findMany({ where: { signatureRequestId: id } });
      expect(proofs.map((p) => [p.kind, p.tenantId])).toEqual([['PASSKEY_SESSION_BOUND', A]]);
      await expectValidEventTimestamp(id);
    }
    // Otro tenant no puede usar la sesión de A (ni sabiendo su id).
    const session = await owner.signingSession.findFirstOrThrow({ where: { tenantId: A } });
    const foreign = await seed(B, ['PASSKEY']);
    await expect(
      runWithTenant(B, () => svc.sign(foreign.request.id, { signerId: 'maria', method: 'PASSKEY', signingSessionId: session.id, consentAccepted: true }, undefined, B)),
    ).rejects.toThrow(/sesi[oó]n/i);
    expect((await owner.signer.findFirstOrThrow({ where: { signatureRequestId: foreign.request.id } })).status).toBe('PENDIENTE');
  });

  it('PASSKEY: la aserción de un tenant no la puede gastar ni leer otro tenant', async () => {
    const a = await seed(A, ['PASSKEY']);
    const assertionId = await passkeyFor(A, a.request.id);
    await expect(runWithTenant(B, () => ceremony.consume({ assertionId, tenantId: B, signatureRequestId: a.request.id, signerId: 'maria' }))).rejects.toThrow(/passkey/i);
    // Con el tenant de B, la fila de A no existe para la app (RLS), aunque se pida por id.
    expect(await runWithTenant(B, () => app.$queryRaw<unknown[]>`SELECT id FROM "PasskeyAssertion" WHERE id = ${assertionId}`)).toEqual([]);
    expect((await owner.passkeyAssertion.findUniqueOrThrow({ where: { id: assertionId } })).consumedAt).toBeNull();
  });

  it('AUTÓGRAFA por enlace público (sin tenant de sesión): estampa la copia, guarda trazo y sello por evento', async () => {
    const { request, document } = await seed(A, ['AUTOGRAFA']);
    const out = await svc.signFromPublicLink(request.id, { signerId: 'maria', method: 'AUTOGRAFA', consentAccepted: true }, STROKE);
    expect(out).toMatchObject({ status: 'FIRMADO', requestStatus: 'COMPLETADA' });

    const doc = await owner.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(doc.presentedObjectKey).toMatch(new RegExp(`^presented/${A}/`));
    expect(doc.hash).toBe(document.hash); // el canónico no se toca
    const presented = storage.objects.get(doc.presentedObjectKey!)!;
    expect(presented.length).toBeGreaterThan(pdf.length);
    expect(createHash('sha256').update(presented).digest('hex')).toBe(doc.presentedHash);

    const consent = await owner.consentAcceptance.findMany({ where: { signatureRequestId: request.id } });
    expect(consent).toHaveLength(1);
    const ts = await expectValidEventTimestamp(request.id);
    const applied = audit.mock.calls.map((c) => (c as unknown as [{ action: string; payload: { signatureHash: string; strokeObjectKey?: string } }])[0]).find((x) => x.action === 'SIGNATURE_APPLIED')!;
    expect(ts.signedHash).toBe(applied.payload.signatureHash);
    expect(applied.payload.strokeObjectKey).toMatch(new RegExp(`^evidence/${A}/`));
  });

  it('AUTÓGRAFA: un usuario de otro tenant no encuentra la solicitud (404) y no deja rastro', async () => {
    const { request } = await seed(A, ['AUTOGRAFA']);
    await expect(runWithTenant(B, () => svc.sign(request.id, { signerId: 'maria', method: 'AUTOGRAFA', consentAccepted: true }, STROKE, B))).rejects.toBeInstanceOf(NotFoundException);
    // Aunque el código pidiera el tenant ajeno, la guarda de RLS lo rechaza antes de tocar la base.
    await expect(runWithTenant(B, () => svc.sign(request.id, { signerId: 'maria', method: 'AUTOGRAFA', consentAccepted: true }, STROKE, A))).rejects.toThrow(/distinto al de la petición/);
    const signer = await owner.signer.findFirstOrThrow({ where: { signatureRequestId: request.id } });
    expect(signer.status).toBe('PENDIENTE');
    expect(await owner.consentAcceptance.count({ where: { signatureRequestId: request.id } })).toBe(0);
    expect(await tsOf(request.id)).toBeNull();
  });

  it('BIOMETRÍA síncrona: el proveedor confirma, la firma se cierra y queda sellada', async () => {
    const { request } = await seed(A, ['BIOMETRICA']);
    const out = await runWithTenant(A, () =>
      svc.sign(request.id, { signerId: 'maria', method: 'BIOMETRICA', biometricSessionId: 'bio-1', consentAccepted: true }, undefined, A),
    );
    expect(out).toMatchObject({ status: 'FIRMADO', requestStatus: 'COMPLETADA' });
    expect(bio.state.seen).toEqual([{ signerId: 'maria', documentHash: (await owner.document.findFirstOrThrow({ where: { tenantId: A } })).hash }]);
    await expectValidEventTimestamp(request.id);
  });

  it('BIOMETRÍA asíncrona: queda pendiente y el reconciliador (barrido de sistema) la cierra con sello por evento', async () => {
    bio.state.next = 'pending';
    const { request } = await seed(A, ['BIOMETRICA']);
    const other = await seed(B, ['BIOMETRICA']);
    for (const [tenant, id] of [[A, request.id], [B, other.request.id]] as const) {
      const out = await runWithTenant(tenant, () =>
        svc.sign(id, { signerId: 'maria', method: 'BIOMETRICA', biometricSessionId: 'bio-2', consentAccepted: true }, undefined, tenant),
      );
      expect(out).toMatchObject({ status: 'PENDIENTE', requestStatus: 'EN_FIRMA' });
    }
    expect(await tsOf(request.id)).toBeNull();

    // Sin tenant de petición (como el @Interval): barre los dos tenants y cierra cada uno en el suyo.
    bio.state.operation = 'completed';
    const result = await reconciler.reconcileDue(0);
    expect(result).toEqual({ checked: 2, completed: 2, failed: 0 });

    for (const id of [request.id, other.request.id]) {
      const signer = await owner.signer.findFirstOrThrow({ where: { signatureRequestId: id } });
      expect(signer).toMatchObject({ status: 'FIRMADO', pendingRef: null });
      expect((await owner.signatureRequest.findUniqueOrThrow({ where: { id } })).status).toBe('COMPLETADA');
      await expectValidEventTimestamp(id);
    }
  });

  it('BIOMETRÍA asíncrona rechazada por el proveedor: el reconciliador la marca RECHAZADA sin sello', async () => {
    bio.state.next = 'pending';
    const { request } = await seed(A, ['BIOMETRICA']);
    await runWithTenant(A, () => svc.sign(request.id, { signerId: 'maria', method: 'BIOMETRICA', biometricSessionId: 'bio-3', consentAccepted: true }, undefined, A));
    bio.state.operation = 'failed';
    expect(await reconciler.reconcileDue(0)).toEqual({ checked: 1, completed: 0, failed: 1 });
    expect((await owner.signer.findFirstOrThrow({ where: { signatureRequestId: request.id } })).status).toBe('RECHAZADO');
    expect((await owner.signatureRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('RECHAZADA');
    expect(await tsOf(request.id)).toBeNull();
  });

  it('P2002 — doble clic en el consentimiento: las dos peticiones terminan bien y queda una sola aceptación', async () => {
    const { request } = await seed(A, ['AUTOGRAFA']);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => svc.recordConsentFromPublicLink(request.id, { signerId: 'maria', ip: '10.0.0.1', userAgent: 'prueba' })),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await owner.consentAcceptance.count({ where: { signatureRequestId: request.id } })).toBe(1);
  });

  it('P2002 — doble clic en firmar (AUTÓGRAFA): una sola firma, una sola copia estampada y un solo sello', async () => {
    const { request } = await seed(A, ['AUTOGRAFA']);
    const outs = await Promise.all(
      Array.from({ length: 3 }, () => svc.signFromPublicLink(request.id, { signerId: 'maria', method: 'AUTOGRAFA', consentAccepted: true }, STROKE)),
    );
    expect(outs.every((o) => o.status === 'FIRMADO')).toBe(true);
    expect(audit.mock.calls.filter((c) => (c as unknown as [{ action: string }])[0].action === 'SIGNATURE_APPLIED')).toHaveLength(1);
    expect([...storage.objects.keys()].filter((k) => k.startsWith(`presented/${A}/`))).toHaveLength(1);
    expect(await owner.signatureEventTimestamp.count({ where: { signatureRequestId: request.id } })).toBe(1);
    await expectValidEventTimestamp(request.id);
  });

  it('dos firmantes en paralelo (PASSKEY y AUTÓGRAFA) en la misma solicitud: ambos firman y cada uno con su sello', async () => {
    const { request } = await seed(A, ['PASSKEY', 'AUTOGRAFA'], ['maria', 'juan']);
    const assertionId = await passkeyFor(A, request.id, 'maria');
    const [m, j] = await Promise.all([
      runWithTenant(A, () => svc.sign(request.id, { signerId: 'maria', method: 'PASSKEY', passkeyAssertionId: assertionId, consentAccepted: true }, undefined, A)),
      svc.signFromPublicLink(request.id, { signerId: 'juan', method: 'AUTOGRAFA', consentAccepted: true }, STROKE),
    ]);
    expect([m.status, j.status]).toEqual(['FIRMADO', 'FIRMADO']);
    expect((await owner.signatureRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('COMPLETADA');
    await expectValidEventTimestamp(request.id, 'maria');
    await expectValidEventTimestamp(request.id, 'juan');
  });

  it('dos AUTÓGRAFAS a la vez en el mismo documento: el candado serializa y la copia final lleva los dos trazos', async () => {
    const { request, document } = await seed(A, ['AUTOGRAFA'], ['maria', 'juan']);
    await Promise.all(
      ['maria', 'juan'].map((signerId) => svc.signFromPublicLink(request.id, { signerId, method: 'AUTOGRAFA', consentAccepted: true }, STROKE)),
    );
    const doc = await owner.document.findUniqueOrThrow({ where: { id: document.id } });
    const final = await PDFDocument.load(storage.objects.get(doc.presentedObjectKey!)!);
    const xobjects = final.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects?.keys().length, 'un trazo por firmante en la copia final (ninguno se perdió)').toBe(2);
    await expectValidEventTimestamp(request.id, 'maria');
    await expectValidEventTimestamp(request.id, 'juan');
  });

  it('sin TSA disponible la firma no se bloquea: queda FIRMADO sin sello por evento', async () => {
    const { request } = await seed(A, ['AUTOGRAFA']);
    process.env.TSA_URL = 'http://127.0.0.1:9/tsr';
    try {
      const out = await svc.signFromPublicLink(request.id, { signerId: 'maria', method: 'AUTOGRAFA', consentAccepted: true }, STROKE);
      expect(out.status).toBe('FIRMADO');
      expect(await tsOf(request.id)).toBeNull();
    } finally {
      process.env.TSA_URL = tsa.url;
    }
  });
});
