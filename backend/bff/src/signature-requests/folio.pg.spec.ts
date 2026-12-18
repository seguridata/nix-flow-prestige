/**
 * Folio por empresa contra un Postgres REAL con el rol de la app (RLS activo). Se omite sin base de pruebas; mismas
 * variables que src/prisma/rls.pg.spec.ts (RLS_TEST_DATABASE_URL y RLS_TEST_OWNER_URL).
 */
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/rls';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);
const TENANTS = ['folio-a', 'folio-b'];

describe.skipIf(!enabled)('folio por empresa (Postgres real, rol de la app)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let previous: { url?: string; rls?: string };

  const cleanup = async () => {
    await owner.signatureRequest.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.document.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.case.deleteMany({ where: { tenantId: { in: TENANTS } } });
  };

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
    for (const t of TENANTS) {
      await owner.case.create({ data: { id: `case-${t}`, tenantId: t, title: 'x' } });
      await owner.document.create({
        data: { id: `doc-${t}`, caseId: `case-${t}`, tenantId: t, filename: 'f.pdf', hash: 'h', objectKey: 'k', enc: {} },
      });
    }
  });

  const create = (tenantId: string) =>
    runWithTenant(tenantId, () =>
      app.signatureRequest.create({ data: { documentId: `doc-${tenantId}`, tenantId }, select: { folio: true } }),
    );

  it('la base asigna 1, 2, 3… por empresa y lo devuelve al crear', async () => {
    expect((await create('folio-a')).folio).toBe(1);
    expect((await create('folio-a')).folio).toBe(2);
    expect((await create('folio-b')).folio).toBe(1);
    expect((await create('folio-a')).folio).toBe(3);
  });

  it('altas simultáneas de la misma empresa no repiten folio', async () => {
    const folios = (await Promise.all(Array.from({ length: 12 }, () => create('folio-a')))).map((r) => r.folio);
    expect([...folios].sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('un folio repetido dentro de la empresa lo rechaza el índice único', async () => {
    await create('folio-a');
    await expect(
      owner.signatureRequest.create({ data: { documentId: 'doc-folio-a', tenantId: 'folio-a', folio: 1 } }),
    ).rejects.toThrow(/Unique constraint/);
  });
});
