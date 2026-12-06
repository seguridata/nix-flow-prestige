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

  it('dentro de una transacción de un tenant, una consulta runAsSystem ve todo y luego se vuelve al tenant (auditoría)', async () => {
    const out = await runWithTenant('a', () =>
      app.$transaction(async (tx) => {
        const mine = await tx.multilateralSignature.findMany({ where: { tenantId: 'a' } });
        const all = await runAsSystem('prueba: derivar tenant', () => tx.multilateralSignature.findMany({ where: { tenantId: 'b' } }));
        const back = await tx.multilateralSignature.findMany({ where: { tenantId: 'a' } });
        const raw = await tx.$queryRaw<{ tenantId: string }[]>`SELECT "tenantId" FROM "MultilateralSignature"`;
        return { mine: mine.length, all: all.length, back: back.length, raw: raw.map((r) => r.tenantId) };
      }),
    );
    expect(out).toEqual({ mine: 1, all: 1, back: 1, raw: ['a'] });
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

  it('todas las tablas con datos de tenant (con tenantId o hijas) tienen RLS activo y política en la base real', async () => {
    const rows = await owner.$queryRaw<{ table: string; rls: boolean; policies: number }[]>`
      SELECT c.relname AS "table", c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'`;
    const unprotected = rows.filter((r) => !r.rls || r.policies < 1).map((r) => r.table);
    expect(unprotected).toEqual([]);
  });

  it('las tablas globales siguen accesibles para el rol de la app', async () => {
    await expect(app.tenant.findMany({ take: 1 })).resolves.toBeDefined();
    await expect(app.$queryRaw`SELECT count(*)::int AS n FROM "AuditAnchor"`).resolves.toBeDefined();
    await expect(app.$queryRaw`SELECT count(*)::int AS n FROM "OneTimeLink"`).resolves.toBeDefined();
  });

  it('una fila hija (WebhookDelivery) solo es visible si lo es su suscripción', async () => {
    await owner.webhookDelivery.deleteMany({});
    await owner.webhookSubscription.deleteMany({ where: { id: { in: ['rls-ws-a', 'rls-ws-b'] } } });
    const sub = (t: string) => owner.webhookSubscription.create({ data: { id: `rls-ws-${t}`, tenantId: t, url: 'https://x', secret: 's', events: ['*'], deliveries: { create: [{ eventType: 'e', eventId: `ev-${t}`, payload: {} }] } } });
    await sub('a');
    await sub('b');
    try {
      const seen = await runWithTenant('a', () => app.webhookDelivery.findMany({ where: {} }));
      expect(seen.map((x) => x.eventId)).toEqual(['ev-a']);
      expect(await app.webhookDelivery.findMany({ where: {} })).toEqual([]);
      const all = await runAsSystem('prueba RLS hijas', () => app.webhookDelivery.findMany({ where: {} }));
      expect(all).toHaveLength(2);
    } finally {
      await owner.webhookDelivery.deleteMany({});
      await owner.webhookSubscription.deleteMany({ where: { id: { in: ['rls-ws-a', 'rls-ws-b'] } } });
    }
  });

  it('una petición de un tenant no puede consultar con el tenant de otro (aunque la consulta esté bien armada)', async () => {
    await expect(runWithTenant('a', () => app.multilateralSignature.findMany({ where: { tenantId: 'b' } }))).rejects.toThrow(/distinto al de la petición/);
    await expect(runWithTenant('a', () => app.multilateralSignature.create({ data: row('b', 'x') }))).rejects.toThrow(/distinto al de la petición/);
    // runAsSystem sí puede (es el camino explícito para operar entre tenants)
    await expect(runAsSystem('prueba', () => runWithTenant('a', () => app.multilateralSignature.findMany({ where: { tenantId: 'b' } })))).resolves.toHaveLength(1);
  });

  it('catálogo de procesos: cada tenant lee lo suyo y lo de la plataforma, no lo de otros, y solo escribe en lo propio', async () => {
    const mk = (tenantId: string) => ({ tenantId, key: `rls-${tenantId}`, name: tenantId, bpmnXml: '<x/>' });
    await owner.processDefinition.deleteMany({ where: { key: { startsWith: 'rls-' } } });
    await owner.processDefinition.createMany({ data: [mk('a'), mk('b'), mk('platform')] });
    try {
      const where = { tenantId: undefined as never, OR: [{ tenantId: 'a' }, { tenantId: 'platform' }], key: { startsWith: 'rls-' } };
      const seen = await runWithTenant('a', () => app.processDefinition.findMany({ where: { OR: where.OR, key: where.key } }));
      expect(seen.map((r) => r.tenantId).sort()).toEqual(['a', 'platform']);
      const onlyPlatform = await runWithTenant('a', () => app.processDefinition.findFirst({ where: { tenantId: 'platform', key: 'rls-platform' } }));
      expect(onlyPlatform?.tenantId).toBe('platform');
      // otro tenant sigue vetado, aunque se mezcle con platform
      await expect(runWithTenant('a', () => app.processDefinition.findMany({ where: { OR: [{ tenantId: 'b' }, { tenantId: 'platform' }] } }))).rejects.toThrow(/distinto al de la petición/);
      // un tenant no puede crear filas de la plataforma
      await expect(runWithTenant('a', () => app.processDefinition.create({ data: { ...mk('platform'), key: 'rls-intruso' } }))).rejects.toThrow(/row-level security/i);
      // el arranque (sin petición) sí siembra filas platform
      await expect(app.processDefinition.create({ data: { ...mk('platform'), key: 'rls-semilla' } })).resolves.toBeDefined();
    } finally {
      await owner.processDefinition.deleteMany({ where: { key: { startsWith: 'rls-' } } });
    }
  });

  it('el tenant de una consulta no se queda en la conexión para la siguiente', async () => {
    for (let i = 0; i < 6; i += 1) await app.multilateralSignature.findMany({ where: { tenantId: 'a' } });
    expect(await app.$queryRaw`SELECT "tenantId" FROM "MultilateralSignature"`).toEqual([]);
  });
});
