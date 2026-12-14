// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { RLS_CHILD_MODELS } from './rls';
import { tenantModels } from './tenant-guard';

/**
 * Barrido de RLS (ADR-004): toda tabla del esquema tiene política de aislamiento por tenant en las migraciones, salvo las
 * globales declaradas aquí con su motivo. Una tabla nueva sin política (o una global sin declarar) rompe esta prueba.
 */
const GLOBAL: Record<string, string> = {
  Tenant: 'directorio global de tenants',
  AuditAnchor: 'cabeza global de la cadena de auditoría',
  OneTimeLink: 'se busca por el hash del token antes de conocer el tenant; el token es el secreto',
};

const migrationsDir = join(__dirname, '..', '..', 'prisma', 'migrations');
const migrationFiles = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => ({ name: d.name, sql: readFileSync(join(migrationsDir, d.name, 'migration.sql'), 'utf8') }));
const sql = migrationFiles.map((m) => m.sql).join('\n');
/** Desde esta migración el modo sistema exige la llave (`prestige_rls.is_system()`); `app.bypass` ya no abre nada. */
const SYSTEM_ROLE_MIGRATION = '20261214220000_rls_rol_de_sistema';

const enabled = new Set([...sql.matchAll(/ALTER TABLE "(\w+)" ENABLE ROW LEVEL SECURITY/g)].map((m) => m[1]));
const policies = new Set([...sql.matchAll(/CREATE POLICY (?!app_role_access)\w+ ON "(\w+)"/g)].map((m) => m[1]));
const appRolePolicies = new Set([...sql.matchAll(/CREATE POLICY app_role_access ON "(\w+)"/g)].map((m) => m[1]));
const models = Prisma.dmmf.datamodel.models.map((m) => m.name);

describe('barrido RLS', () => {
  it('ninguna migración posterior al rol de sistema vuelve a usar app.bypass en una política', () => {
    const later = migrationFiles.filter((m) => m.name > SYSTEM_ROLE_MIGRATION && /app\.bypass/.test(m.sql)).map((m) => m.name);
    expect(migrationFiles.some((m) => m.name === SYSTEM_ROLE_MIGRATION)).toBe(true);
    expect(later).toEqual([]);
  });

  it('las migraciones traen políticas (el barrido no está vacío)', () => {
    expect(policies.size).toBeGreaterThan(20);
  });

  it('toda tabla con tenantId tiene RLS activo y una política', () => {
    const missing = [...tenantModels()].filter((m) => !enabled.has(m) || !policies.has(m));
    expect(missing).toEqual([]);
  });

  it('toda tabla sin tenantId o está cubierta por política (hijas) o está declarada global con motivo', () => {
    const uncovered = models.filter((m) => !tenantModels().has(m) && !(enabled.has(m) && policies.has(m)) && !(m in GLOBAL));
    expect(uncovered).toEqual([]);
  });

  it('las hijas con política (sin tenantId) son exactamente las que el gancho de RLS conoce', () => {
    const children = models.filter((m) => !tenantModels().has(m) && enabled.has(m) && policies.has(m)).sort();
    expect(children).toEqual([...RLS_CHILD_MODELS].sort());
  });

  it('lo declarado global solo tiene la política del rol de la app (no de tenant) y RLS activo, o el rol quedaría sin acceso', () => {
    expect(Object.keys(GLOBAL).filter((m) => policies.has(m))).toEqual([]);
    expect(Object.keys(GLOBAL).filter((m) => !appRolePolicies.has(m) || !enabled.has(m))).toEqual([]);
    expect(Object.keys(GLOBAL).filter((m) => !models.includes(m))).toEqual([]);
  });
});
