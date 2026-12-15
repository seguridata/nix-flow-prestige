/**
 * Cuotas por tenant contra Postgres real con el rol de la app y RLS (mismas variables que src/prisma/rls.pg.spec.ts):
 *   RLS_TEST_DATABASE_URL = rol `prestige_app`; RLS_TEST_OWNER_URL = dueño (siembra y limpieza).
 */
import { createHash, randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/rls';
import { TenantIdResolver } from '../prisma/tenant-id-resolver';
import { TenantQuotaService } from './tenant-quota.service';
import { parseTenantQuotas, TENANT_QUOTAS_KEY } from './tenant-quotas';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);
// Llave efímera por corrida: se registra como dueño y se borra al final.
const SYSTEM_KEY = randomBytes(32).toString('hex');
const SLUG = 'cuotas-a';
const OTHER = 'cuotas-b';

describe('tenant.quotas (validación)', () => {
  it('acepta solo enteros ≥ 0 de los campos conocidos', () => {
    expect(parseTenantQuotas({ maxMembers: 3, maxStorageBytes: 0 })).toEqual({ maxMembers: 3, maxStorageBytes: 0 });
    expect(parseTenantQuotas(null)).toEqual({});
    expect(() => parseTenantQuotas({ maxMembers: -1 })).toThrow(/entero/);
    expect(() => parseTenantQuotas({ maxMembers: 1.5 })).toThrow(/entero/);
    expect(() => parseTenantQuotas({ ilimitado: true })).toThrow(/desconocido/);
    expect(() => parseTenantQuotas([1])).toThrow(/objeto/);
  });
});

describe.skipIf(!enabled)('Cuotas por tenant en Postgres real (rol de la app, RLS)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let quotas: TenantQuotaService;
  let tenantUuid: string;
  const previous: Record<string, string | undefined> = {};

  async function cleanup() {
    for (const slug of [SLUG, OTHER]) {
      await owner.signer.deleteMany({ where: { signatureRequest: { tenantId: slug } } });
      await owner.signatureRequest.deleteMany({ where: { tenantId: slug } });
      await owner.document.deleteMany({ where: { tenantId: slug } });
      await owner.case.deleteMany({ where: { tenantId: slug } });
      await owner.tenant.deleteMany({ where: { slug } }); // membresías y políticas caen en cascada
    }
  }

  async function seedDocument(slug: string, sizeBytes: number) {
    const kase = await owner.case.create({ data: { tenantId: slug, title: 'Expediente' } });
    return owner.document.create({
      data: { caseId: kase.id, tenantId: slug, filename: 'a.pdf', hash: createHash('sha256').update(`${Math.random()}`).digest('hex'), objectKey: `k/${Math.random()}`, enc: {}, sizeBytes },
    });
  }

  beforeAll(async () => {
    for (const k of ['DATABASE_URL', 'RLS_ENABLED', 'RLS_SYSTEM_KEY']) previous[k] = process.env[k];
    process.env.DATABASE_URL = APP_URL;
    process.env.RLS_ENABLED = 'true';
    process.env.RLS_SYSTEM_KEY = SYSTEM_KEY;
    app = new PrismaService();
    await app.$connect();
    owner = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
    quotas = new TenantQuotaService(app, new TenantIdResolver(app));
  });

  afterAll(async () => {
    if (!owner) return;
    await cleanup();
    await app.$disconnect();
    await owner.$disconnect();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(async () => {
    await cleanup();
    const t = await owner.tenant.create({ data: { slug: SLUG, name: 'Cuotas A' } });
    await owner.tenant.create({ data: { slug: OTHER, name: 'Cuotas B' } });
    tenantUuid = t.id;
  });

  const inTenant = <T>(fn: () => Promise<T>) => runWithTenant(SLUG, fn, tenantUuid);

  it('sin política no hay límites y el uso se cuenta solo del propio tenant', async () => {
    await seedDocument(SLUG, 1000);
    await seedDocument(OTHER, 999_999);
    await owner.tenantMembership.create({ data: { tenantId: tenantUuid, userId: 'ana', roles: ['admin'] } });
    const summary = await inTenant(() => quotas.summary(SLUG));
    expect(summary.limits).toEqual({});
    expect(summary.usage).toMatchObject({ tenant: SLUG, members: 1, storageBytes: 1000, signatureRequestsThisMonth: 0 });
    await expect(inTenant(() => quotas.assertCanStore(SLUG, 10 ** 12))).resolves.toBeUndefined();
  });

  it('almacenamiento: rechaza el archivo que pasaría el límite (429 QUOTA_EXCEEDED)', async () => {
    await owner.policy.create({ data: { tenantId: tenantUuid, key: TENANT_QUOTAS_KEY, value: { maxStorageBytes: 1500 } } });
    await seedDocument(SLUG, 1000);
    await expect(inTenant(() => quotas.assertCanStore(SLUG, 500))).resolves.toBeUndefined();
    await expect(inTenant(() => quotas.assertCanStore(SLUG, 501))).rejects.toMatchObject({
      status: 429,
      response: { error: 'QUOTA_EXCEEDED', quota: 'storage', limit: 1500, used: 1000 },
    });
  });

  it('solicitudes del mes: cuenta solo las de este mes y de este tenant', async () => {
    await owner.policy.create({ data: { tenantId: tenantUuid, key: TENANT_QUOTAS_KEY, value: { maxSignatureRequestsPerMonth: 1 } } });
    const doc = await seedDocument(SLUG, 10);
    const old = new Date(Date.UTC(2020, 0, 15));
    await owner.signatureRequest.create({ data: { documentId: doc.id, tenantId: SLUG, methods: ['ACCEPT'], createdAt: old } });
    await expect(inTenant(() => quotas.assertCanCreateSignatureRequest(SLUG))).resolves.toBeUndefined();
    await owner.signatureRequest.create({ data: { documentId: doc.id, tenantId: SLUG, methods: ['ACCEPT'] } });
    await expect(inTenant(() => quotas.assertCanCreateSignatureRequest(SLUG))).rejects.toMatchObject({ status: 429 });
  });

  it('miembros: no deja activar uno más, pero sí editar o reactivar dentro del límite', async () => {
    await owner.policy.create({ data: { tenantId: tenantUuid, key: TENANT_QUOTAS_KEY, value: { maxMembers: 1 } } });
    await owner.tenantMembership.create({ data: { tenantId: tenantUuid, userId: 'ana', roles: ['admin'] } });
    await expect(inTenant(() => quotas.assertCanAddMember(tenantUuid, 'ana', true))).resolves.toBeUndefined(); // editar
    await expect(inTenant(() => quotas.assertCanAddMember(tenantUuid, 'luis', false))).resolves.toBeUndefined(); // inactivo
    await expect(inTenant(() => quotas.assertCanAddMember(tenantUuid, 'luis', true))).rejects.toMatchObject({
      response: { quota: 'members', limit: 1, used: 1 },
    });
  });
});
