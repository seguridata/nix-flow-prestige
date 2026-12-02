/**
 * RLS contra un Postgres REAL con el rol de la app (sin privilegios). Se omite si no hay base de pruebas:
 *   RLS_TEST_DATABASE_URL  = URL del rol `prestige_app` (prisma/rls/app-role.sql)
 *   RLS_TEST_OWNER_URL     = URL del dueño de la base (siembra y limpieza; ignora las políticas)
 * Ejemplo (WSL):  docker run -d -p 55432:5432 -e POSTGRES_PASSWORD=owner -e POSTGRES_DB=prestige postgres:18
 *   → prisma migrate deploy con la URL del dueño → app-role.sql → estas dos variables → vitest run src/prisma/rls.pg.spec.ts
 */
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from './prisma.service';
import { assertRlsEffective, runWithTenant } from './rls';
import { runAsSystem } from './tenant-guard';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);

const CERT = { serialNumber: '01', subject: 'CN=a', issuer: 'CN=a', notBefore: 'a', notAfter: 'b' };
const row = (tenantId: string, signerId = 'maria') => ({
  signatureRequestId: `sr-${tenantId}`,
  signerId,
  tenantId,
  processId: 'ml-1',
  certificate: CERT,
});

describe.skipIf(!enabled)('RLS en Postgres real (rol de la app)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let previous: { url?: string; rls?: string };

  beforeAll(async () => {
    previous = { url: process.env.DATABASE_URL, rls: process.env.RLS_ENABLED };
    process.env.DATABASE_URL = APP_URL;
    process.env.RLS_ENABLED = 'true';
    app = new PrismaService();
    await app.$connect();
    owner = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  });

  afterAll(async () => {
    await owner.multilateralSignature.deleteMany({});
    await app.$disconnect();
    await owner.$disconnect();
    process.env.DATABASE_URL = previous.url;
    process.env.RLS_ENABLED = previous.rls;
  });

  beforeEach(async () => {
    await owner.multilateralSignature.deleteMany({});
    await owner.multilateralSignature.createMany({ data: [row('a'), row('b')] });
  });

  it('el rol de la app queda sujeto a las políticas (ni dueño ni BYPASSRLS)', async () => {
    await expect(assertRlsEffective(app)).resolves.toBeUndefined();
    const [{ bypass }] = await app.$queryRaw<{ bypass: boolean }[]>`SELECT rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
    expect(bypass).toBe(false);
  });

  it('el dueño sí ve todo: confirma que las políticas solo aplican al rol de la app', async () => {
    expect(await owner.multilateralSignature.count()).toBe(2);
  });

  it('una consulta del modelo solo devuelve las filas de su tenant', async () => {
    const a = await app.multilateralSignature.findMany({ where: { tenantId: 'a' } });
    expect(a.map((r) => r.tenantId)).toEqual(['a']);
    expect(await app.multilateralSignature.findMany({ where: { tenantId: 'c' } })).toEqual([]);
  });

  it('SQL crudo sin tenant no ve nada (falla cerrado) y con el tenant de la petición ve solo el suyo', async () => {
    expect(await app.$queryRaw`SELECT "tenantId" FROM "MultilateralSignature"`).toEqual([]);
    const seen = await runWithTenant('a', () => app.$queryRaw<{ tenantId: string }[]>`SELECT "tenantId" FROM "MultilateralSignature"`);
    expect(seen.map((r) => r.tenantId)).toEqual(['a']);
  });

  it('runAsSystem ve todos los tenants', async () => {
    const all = await runAsSystem('prueba RLS', () => app.multilateralSignature.findMany({}));
    expect(all.map((r) => r.tenantId).sort()).toEqual(['a', 'b']);
  });

  it('escribir una fila de otro tenant que el de la transacción lo rechaza Postgres (WITH CHECK)', async () => {
    await expect(
      runWithTenant('a', () => app.$executeRaw`INSERT INTO "MultilateralSignature" ("id","signatureRequestId","signerId","tenantId","processId","certificate") VALUES ('x1','sr-x','m','b','p','{}')`),
    ).rejects.toThrow(/row-level security/i);
  });

  it('crear con el modelo fija el tenant de los datos y no se puede tocar una fila ajena', async () => {
    const created = await app.multilateralSignature.create({ data: row('a', 'juan') });
    expect(created.tenantId).toBe('a');
    const touched = await app.multilateralSignature.updateMany({ where: { tenantId: 'a', signatureRequestId: 'sr-b' }, data: { processId: 'x' } });
    expect(touched.count).toBe(0);
    expect((await owner.multilateralSignature.findMany({ where: { tenantId: 'b' } }))[0]!.processId).toBe('ml-1');
  });

  it('transacción interactiva: queda fijada a un tenant y no deja cambiarlo', async () => {
    const inside = await app.$transaction(async (tx) => {
      const rows = await tx.multilateralSignature.findMany({ where: { tenantId: 'a' } });
      const raw = await tx.$queryRaw<{ tenantId: string }[]>`SELECT "tenantId" FROM "MultilateralSignature"`;
      return { rows: rows.length, raw: raw.map((r) => r.tenantId) };
    });
    expect(inside).toEqual({ rows: 1, raw: ['a'] });

    await expect(
      app.$transaction(async (tx) => {
        await tx.multilateralSignature.findMany({ where: { tenantId: 'a' } });
        await tx.multilateralSignature.findMany({ where: { tenantId: 'b' } });
      }),
    ).rejects.toThrow(/cambiar de tenant/);
  });

  it('transacción interactiva con el tenant de la petición: el SQL crudo del inicio ya lo respeta', async () => {
    const raw = await runWithTenant('b', () =>
      app.$transaction(async (tx) => (await tx.$queryRaw<{ tenantId: string }[]>`SELECT "tenantId" FROM "MultilateralSignature"`).map((r) => r.tenantId)),
    );
    expect(raw).toEqual(['b']);
  });

  it('una consulta con el cliente global dentro de una transacción interactiva usa su propia conexión y tenant', async () => {
    const out = await app.$transaction(async (tx) => {
      const inTx = await tx.multilateralSignature.findMany({ where: { tenantId: 'a' } });
      const outside = await app.multilateralSignature.findMany({ where: { tenantId: 'a' } });
      return [inTx.length, outside.length];
    });
    expect(out).toEqual([1, 1]);
  });

  it('transacción de lote: usa el tenant de la petición y devuelve solo los resultados de las consultas', async () => {
    const [rows, count] = await runWithTenant('a', () =>
      app.$transaction([app.multilateralSignature.findMany({ where: { tenantId: 'a' } }), app.multilateralSignature.count({ where: { tenantId: 'a' } })]),
    );
    expect(rows).toHaveLength(1);
    expect(count).toBe(1);
  });

  it('el tenant de una consulta no se queda en la conexión para la siguiente', async () => {
    for (let i = 0; i < 6; i += 1) await app.multilateralSignature.findMany({ where: { tenantId: 'a' } });
    expect(await app.$queryRaw`SELECT "tenantId" FROM "MultilateralSignature"`).toEqual([]);
  });
});
