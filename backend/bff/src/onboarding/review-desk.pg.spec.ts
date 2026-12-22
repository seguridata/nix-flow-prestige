/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Mesa de control contra un Postgres REAL con el rol de la app (RLS activo). Se omite sin base de pruebas; mismas
 * variables que src/prisma/rls.pg.spec.ts (RLS_TEST_DATABASE_URL y RLS_TEST_OWNER_URL).
 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/rls';
import { OnboardingService } from './onboarding.service';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);
const T = 'mesa-a';
const OTHER = 'mesa-b';
const REASON = 'La foto del frente está borrosa';
const JPG = (fill: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, fill)]);

const RH = { actorId: 'luis', actorName: 'Luis', tenantId: T };
const REQUESTER = { actorId: 'ana', actorName: 'Ana', tenantId: T };

describe.skipIf(!enabled)('mesa de control (Postgres real, rol de la app)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let previous: { url?: string; rls?: string };
  let objects: Map<string, Buffer>;
  let collab: { audit: ReturnType<typeof vi.fn>; notify: ReturnType<typeof vi.fn> };
  let ocr: { recognizeIne: ReturnType<typeof vi.fn> };
  let bio: { kind: string; analyze: ReturnType<typeof vi.fn> };
  let svc: OnboardingService;

  const cleanup = () => owner.onboardingCase.deleteMany({ where: { tenantId: { in: [T, OTHER] } } });
  const as = <R>(tenant: string, fn: () => Promise<R>) => runWithTenant(tenant, fn);
  const run = <R>(fn: () => Promise<R>) => as(T, fn);
  const row = (id = 'mesa-1') => owner.onboardingCase.findUniqueOrThrow({ where: { id } });
  const actions = () => collab.audit.mock.calls.map((c: any) => c[0].action);
  const audited = (action: string) => collab.audit.mock.calls.map((c: any) => c[0]).find((e: any) => e.action === action);

  beforeAll(async () => {
    previous = { url: process.env.DATABASE_URL, rls: process.env.RLS_ENABLED };
    process.env.DATABASE_URL = APP_URL;
    process.env.RLS_ENABLED = 'true';
    app = new PrismaService();
    await app.$connect();
    owner = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  });

  afterAll(async () => {
    await cleanup();
    await app.$disconnect();
    await owner.$disconnect();
    process.env.DATABASE_URL = previous.url;
    process.env.RLS_ENABLED = previous.rls;
  });

  beforeEach(async () => {
    await cleanup();
    objects = new Map();
    let n = 0;
    const storage = {
      putObject: vi.fn(async ({ prefix, filename, bytes }: any) => {
        const objectKey = `${prefix}/${(n += 1)}-${filename}`;
        objects.set(objectKey, bytes);
        return { objectKey, sha256: `h${n}`, sizeBytes: bytes.length, enc: {} };
      }),
      getObject: vi.fn(async (key: string) => objects.get(key)!),
      deleteObject: vi.fn(async (key: string) => void objects.delete(key)),
    };
    collab = { audit: vi.fn(async () => undefined), notify: vi.fn(async () => undefined) };
    ocr = { recognizeIne: vi.fn(async () => ({ engine: 't', fields: {} })) };
    const pass = { engine: 'local', livenessOk: true, livenessScore: 1, faceMatchOk: true, faceMatchScore: 0.9, sessionId: null, reasons: [] };
    bio = { kind: 'local', analyze: vi.fn(async () => pass) };
    svc = new OnboardingService(
      app,
      collab as any,
      {} as any,
      storage as any,
      { emit: vi.fn(async () => undefined) } as any,
      ocr as any,
      { kind: 'heuristic', verify: vi.fn(async () => ({ ok: true })) } as any,
      bio as any,
    );
    await owner.onboardingCase.create({
      data: {
        id: 'mesa-1',
        tenantId: T,
        status: 'DATOS',
        fullName: 'Persona de Prueba',
        email: 'persona@example.com',
        username: 'ppersona',
        requestedBy: 'ana',
        biometricConsentAt: new Date(),
      },
    });
  });

  const ine = (part: 'front' | 'back', fill = 1) => run(() => svc.attachIne('mesa-1', { [part]: JPG(fill), ...REQUESTER }));
  const selfie = (fill = 9) => run(() => svc.captureLiveness('mesa-1', { selfie: JPG(fill), ...REQUESTER }));
  const complete = async () => {
    await ine('front', 1);
    await ine('back', 2);
    await selfie();
  };

  it('con todas las pruebas llega a revisión y anota desde cuándo espera, pero no se aprueba sola', async () => {
    await complete();
    const r = await row();
    expect(r.status).toBe('EN_REVISION');
    expect(r.submittedAt).toBeInstanceOf(Date);
    expect(r.enabledSignerId).toBeNull();
    expect(r.reviewedBy).toBeNull();
  });

  it('la verificación automática de la INE nunca aprueba el alta', async () => {
    await complete();
    vi.stubEnv('IDENTITY_AUTOVERIFY', 'true');
    await run(() => svc.verifyIne('mesa-1', REQUESTER));
    vi.unstubAllEnvs();
    expect(await row()).toMatchObject({ status: 'EN_REVISION', ineVerified: true, enabledSignerId: null, reviewedBy: null });
  });

  it('aprobar: otra persona, en un paso, con quién, cuándo y nota', async () => {
    await complete();
    await run(() => svc.enable('mesa-1', { ...RH, ineReviewed: true, notes: 'Todo coincide' }));
    const r = await row();
    expect(r).toMatchObject({ status: 'HABILITADO', ineVerified: true, reviewedBy: 'luis', reviewedByName: 'Luis', reviewReason: 'Todo coincide' });
    expect(r.reviewedAt).toBeInstanceOf(Date);
    expect(actions().slice(-2)).toEqual(['INE_VERIFIED', 'SIGNER_ENABLED']);
  });

  it('sin declarar que cotejó la INE no se aprueba', async () => {
    await complete();
    await expect(run(() => svc.enable('mesa-1', RH))).rejects.toBeInstanceOf(BadRequestException);
    expect((await row()).status).toBe('EN_REVISION');
  });

  it('quien pidió el alta, o la propia persona, no aprueba, no pide corrección ni rechaza', async () => {
    await complete();
    for (const actorId of ['ana', 'PPERSONA']) {
      const who = { ...RH, actorId };
      await expect(run(() => svc.enable('mesa-1', { ...who, ineReviewed: true }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(run(() => svc.requestCorrection('mesa-1', { ...who, items: ['SELFIE'], notes: REASON }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(run(() => svc.reject('mesa-1', { ...who, notes: REASON }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(run(() => svc.verifyIne('mesa-1', who))).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect((await row()).status).toBe('EN_REVISION');
    expect((await run(() => svc.get('mesa-1', T, 'ana'))).reviewBlock).toBe('REQUESTER');
    expect((await run(() => svc.get('mesa-1', T, 'luis'))).reviewBlock).toBeNull();
  });

  it('pedir corrección: avisa el motivo a quien la pidió y vuelve sola a revisión al corregir todo', async () => {
    await complete();
    await run(() => svc.requestCorrection('mesa-1', { ...RH, items: ['INE_FRENTE', 'DATOS'], notes: REASON }));
    expect(await row()).toMatchObject({ status: 'CORRECCION', correctionItems: ['INE_FRENTE', 'DATOS'], reviewReason: REASON, reviewedBy: 'luis' });
    expect(audited('CORRECTION_REQUESTED').payload).toEqual({ items: ['INE_FRENTE', 'DATOS'], notes: REASON });
    expect(collab.notify).toHaveBeenLastCalledWith('ana', 'Alta por corregir', expect.stringContaining(REASON), '/onboarding/mesa-1', T);
    await expect(run(() => svc.enable('mesa-1', { ...RH, ineReviewed: true }))).rejects.toBeInstanceOf(BadRequestException);

    await ine('front', 3);
    expect(await row()).toMatchObject({ status: 'CORRECCION', correctionItems: ['DATOS'] });
    await run(() => svc.update('mesa-1', { ...REQUESTER, curp: 'ROAE900101HDFSNM09' }));
    expect(await row()).toMatchObject({ status: 'EN_REVISION', correctionItems: [] });
  });

  it('devolver sin cambios exige explicación', async () => {
    await complete();
    await run(() => svc.requestCorrection('mesa-1', { ...RH, items: ['DATOS'], notes: REASON }));
    await expect(run(() => svc.resubmit('mesa-1', { ...REQUESTER, notes: 'ok' }))).rejects.toBeInstanceOf(BadRequestException);
    await run(() => svc.resubmit('mesa-1', { ...REQUESTER, notes: 'El nombre va así en su INE' }));
    expect(await row()).toMatchObject({ status: 'EN_REVISION', correctionItems: [] });
    expect(actions()).toContain('CORRECTION_RESUBMITTED');
  });

  it.each(['', '   corto   '])('rechazar y corregir exigen un motivo (%j)', async (notes) => {
    await complete();
    await expect(run(() => svc.reject('mesa-1', { ...RH, notes }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(() => svc.requestCorrection('mesa-1', { ...RH, items: ['SELFIE'], notes }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('un alta rechazada no se verifica, no se aprueba y no se reabre', async () => {
    await complete();
    await run(() => svc.reject('mesa-1', { ...RH, notes: REASON }));
    const otra = { ...RH, actorId: 'marta' };
    await expect(run(() => svc.verifyIne('mesa-1', otra))).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(() => svc.enable('mesa-1', { ...otra, ineReviewed: true }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(ine('front', 5)).rejects.toBeInstanceOf(BadRequestException);
    expect(await row()).toMatchObject({ status: 'RECHAZADO', reviewReason: REASON, reviewedBy: 'luis' });
  });

  it('revocar una firma habilitada sí puede hacerlo quien pidió el alta', async () => {
    await complete();
    await run(() => svc.enable('mesa-1', { ...RH, ineReviewed: true }));
    await run(() => svc.reject('mesa-1', { ...REQUESTER, notes: 'Dejó la empresa hoy' }));
    expect((await row()).status).toBe('RECHAZADO');
    expect(audited('ONBOARDING_REJECTED').payload.previousStatus).toBe('HABILITADO');
  });

  it('cambiar la INE anula su verificación y repite la comparación facial con el retrato nuevo', async () => {
    await complete();
    await run(() => svc.verifyIne('mesa-1', RH));
    bio.analyze.mockResolvedValueOnce({ engine: 'local', livenessOk: true, livenessScore: 1, faceMatchOk: false, faceMatchScore: 0.2, sessionId: null, reasons: [] });
    await ine('front', 7);
    expect(await row()).toMatchObject({ status: 'EN_REVISION', ineVerified: false, faceMatchOk: false, faceMatchScore: 0.2 });
    // El motor dice que no coincide: aprobar exige anular con motivo.
    await expect(run(() => svc.enable('mesa-1', { ...RH, ineReviewed: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('dos decisiones a la vez: solo una queda', async () => {
    await complete();
    const seenUpdatedAt = (await row()).updatedAt.toISOString();
    const results = await Promise.allSettled([
      run(() => svc.enable('mesa-1', { ...RH, ineReviewed: true, seenUpdatedAt })),
      run(() => svc.reject('mesa-1', { ...RH, actorId: 'marta', notes: REASON, seenUpdatedAt })),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(actions().filter((a: string) => a === 'SIGNER_ENABLED' || a === 'ONBOARDING_REJECTED')).toHaveLength(1);
  });

  it('si las pruebas cambiaron después de abrirla, la decisión no pasa', async () => {
    await complete();
    const seenUpdatedAt = (await row()).updatedAt.toISOString();
    await selfie(4);
    await expect(run(() => svc.enable('mesa-1', { ...RH, ineReviewed: true, seenUpdatedAt }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('frente y reverso subidos a la vez: no se pierde ninguno y el OCR usa los dos', async () => {
    await Promise.all([ine('front', 1), ine('back', 2)]);
    const r = await row();
    expect(r.status).toBe('INE');
    expect(r.ineFront && r.ineBack).toBeTruthy();
    expect(ocr.recognizeIne).toHaveBeenCalled();
    expect(r.ineOcr).toMatchObject({ engine: 't' });
  });

  it('una decisión tomada mientras se procesaba una captura no se deshace, y la imagen no queda suelta', async () => {
    await complete();
    const before = objects.size;
    ocr.recognizeIne.mockImplementationOnce(async () => {
      await run(() => svc.reject('mesa-1', { ...RH, notes: REASON }));
      return { engine: 't', fields: {} };
    });
    await expect(ine('front', 8)).rejects.toBeInstanceOf(BadRequestException);
    expect((await row()).status).toBe('RECHAZADO');
    expect(objects.size).toBe(before);
  });

  it('ver una imagen la entrega con su tipo real y registra cada consulta', async () => {
    await complete();
    const { bytes, mime } = await run(() => svc.evidence('mesa-1', 'ine-front', RH));
    expect(mime).toBe('image/jpeg');
    expect(bytes.equals(JPG(1))).toBe(true);
    await run(() => svc.evidence('mesa-1', 'ine-front', RH));
    const views = collab.audit.mock.calls.map((c: any) => c[0]).filter((e: any) => e.action === 'EVIDENCE_VIEWED');
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({ actorId: 'luis', payload: { part: 'ine-front' } });
  });

  it('si no se puede registrar la consulta, la imagen no se entrega', async () => {
    await complete();
    collab.audit.mockRejectedValueOnce(new Error('sin auditoría'));
    await expect(run(() => svc.evidence('mesa-1', 'selfie', RH))).rejects.toThrow('sin auditoría');
  });

  it('otra empresa no ve ni decide', async () => {
    await complete();
    const intruder = { ...RH, tenantId: OTHER };
    await expect(as(OTHER, () => svc.evidence('mesa-1', 'selfie', intruder))).rejects.toBeInstanceOf(NotFoundException);
    await expect(as(OTHER, () => svc.enable('mesa-1', { ...intruder, ineReviewed: true }))).rejects.toBeInstanceOf(NotFoundException);
    // Aunque el código pasara el tenant equivocado, la capa de RLS corta la consulta.
    await expect(as(OTHER, () => svc.get('mesa-1', T))).rejects.toThrow(/RLS/);
    await expect(run(() => svc.evidence('mesa-1', 'constructor', RH))).rejects.toBeInstanceOf(NotFoundException);
  });
});
