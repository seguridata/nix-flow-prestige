/**
 * RLS (ADR-004, segunda cerradura). Postgres decide qué filas ve cada consulta según dos ajustes de la
 * TRANSACCIÓN: `app.tenant` (el tenant) y `app.system_key` (solo dentro de `runAsSystem`). Las políticas viven en las
 * migraciones; aquí se fijan esos ajustes en cada consulta.
 *
 * Modo sistema (migración 20261214220000_rls_rol_de_sistema): Postgres solo lo concede si `app.system_key` es la llave
 * registrada (guarda su SHA-256 en `prestige_rls.system_key`, que el rol de la app no puede leer). La llave vive en
 * RLS_SYSTEM_KEY y viaja como parámetro; fijar cualquier otro ajuste desde SQL no abre nada.
 *
 * Cómo se fija el tenant:
 *  - Consulta suelta de un modelo con tenant: el tenant sale de sus propios argumentos (`where`/`data`, que la guarda
 *    ADR-004 ya exige) y la consulta corre junto a `set_config` en UNA transacción de lote.
 *  - Transacción interactiva (`$transaction(async tx => …)`): el envoltorio fija el tenant en la conexión de la
 *    transacción (el de la petición, o el de la primera consulta) y no admite cambiarlo.
 *  - Lote (`$transaction([...])`) y SQL crudo: usan el tenant de la petición (`runWithTenant`).
 *  - Sin tenant, el ajuste queda vacío y las políticas no devuelven nada (falla cerrado).
 *
 * Solo hace efecto si `RLS_ENABLED=true` y la app se conecta con un rol que NO es dueño de las tablas ni tiene
 * BYPASSRLS (ver prisma/rls/app-role.sql); con el rol dueño las políticas no se aplican.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { inSystemContext, runAsSystem, tenantModels } from './tenant-guard';

interface Scope {
  tx: Prisma.TransactionClient;
  /** Lo que ya se fijó en la conexión de la transacción: el tenant, `bypass` o `undefined` si aún nada. */
  applied?: string;
}
interface Ctx {
  tenant?: string;
  /** UUID del tenant de la petición (lo guardan `TenantMembership` y `Policy`); solo si la entrada lo conoce. */
  tenantUuid?: string;
  scope?: Scope;
}

const store = new AsyncLocalStorage<Ctx>();
/** Marca las llamadas internas que fijan el ajuste: no deben volver a pasar por el gancho de SQL crudo (recursión). */
const applyingConfig = new AsyncLocalStorage<true>();
const log = new Logger('Rls');

export const rlsEnabled = (): boolean => process.env.RLS_ENABLED === 'true';

/** Corre `fn` con el tenant de la petición (lo usan los puntos de entrada que ya saben quién es el tenant). */
export function runWithTenant<T>(tenant: string, fn: () => Promise<T>, tenantUuid?: string): Promise<T> {
  return store.run(ctxFor(tenant, tenantUuid), async () => await fn());
}

/** Contexto nuevo para un tenant: el UUID previo solo se conserva si sigue siendo el mismo tenant. */
function ctxFor(tenant: string, tenantUuid?: string): Ctx {
  const prev = store.getStore();
  return { ...prev, tenant, tenantUuid: tenantUuid ?? (prev?.tenant === tenant ? prev.tenantUuid : undefined) };
}

/** Fija el tenant para el resto de la petición actual (guarda de autenticación). */
export function enterTenant(tenant: string, tenantUuid?: string): void {
  store.enterWith(ctxFor(tenant, tenantUuid));
}

export const currentTenant = (): string | undefined => store.getStore()?.tenant;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function fromWhere(where: unknown, out: Set<string>): void {
  if (!isObj(where)) return;
  const t = where.tenantId;
  if (typeof t === 'string' && t) out.add(t);
  else if (isObj(t) && typeof t.equals === 'string' && t.equals) out.add(t.equals);
  for (const [key, value] of Object.entries(where)) {
    if (key.split('_').includes('tenantId') && isObj(value) && typeof value.tenantId === 'string') out.add(value.tenantId);
  }
  for (const k of ['AND', 'OR'] as const) {
    const v = where[k];
    for (const w of Array.isArray(v) ? v : v === undefined ? [] : [v]) fromWhere(w, out);
  }
}

function fromData(data: unknown, out: Set<string>): void {
  if (Array.isArray(data)) return data.forEach((d) => fromData(d, out));
  if (isObj(data) && typeof data.tenantId === 'string' && data.tenantId) out.add(data.tenantId);
}

/** Todos los tenants que nombran los argumentos de una consulta. */
export function tenantsInArgs(args: unknown): Set<string> {
  const found = new Set<string>();
  if (!isObj(args)) return found;
  fromWhere(args.where, found);
  fromData(args.data, found);
  fromData(args.create, found);
  return found;
}

/** Tenant que fijan los argumentos de una consulta; `undefined` si no dicen ninguno. Lanza si dicen más de uno. */
export function tenantFromArgs(args: unknown): string | undefined {
  const found = tenantsInArgs(args);
  if (found.size > 1) throw new Error('RLS: la consulta toca más de un tenant; se rechaza');
  return [...found][0];
}

/** Tenant de las filas compartidas de la plataforma (catálogo de procesos): las puede leer cualquier tenant. */
export const PLATFORM_TENANT = 'platform';
/** Modelos que guardan filas de la plataforma junto a las de cada tenant (la política deja LEER las `platform`). */
const PLATFORM_SHARED_MODELS: ReadonlySet<string> = new Set(['ProcessDefinition']);

/**
 * Tenant de una consulta sobre un modelo con filas de plataforma. `{ tenantId } o { tenantId: 'platform' }` es una lectura
 * legítima del tenant de la petición; solo `platform` sin petición (arranque que siembra el catálogo) fija `platform`, y
 * con petición el alta de filas `platform` queda rechazada por la política (WITH CHECK).
 */
export function platformAwareTenant(found: ReadonlySet<string>, requestTenant: string | undefined): string | undefined {
  const others = [...found].filter((t) => t !== PLATFORM_TENANT);
  if (others.length > 1) throw new Error('RLS: la consulta toca más de un tenant; se rechaza');
  if (others.length === 1) return others[0];
  return found.has(PLATFORM_TENANT) ? (requestTenant ?? PLATFORM_TENANT) : undefined;
}

/** Hijas sin `tenantId`: su política depende de la fila padre, así que también necesitan el tenant de la petición. */
export const RLS_CHILD_MODELS: ReadonlySet<string> = new Set(['Signer', 'ConsentAcceptance', 'SignatureEventTimestamp', 'WebhookDelivery']);

/**
 * Modelos cuyo `tenantId` es el UUID del tenant y no el slug de la sesión: los que tienen la relación con `Tenant`
 * (hoy TenantMembership, Policy y CatalogEntry). Se deriva del esquema para que un modelo nuevo no quede fuera.
 */
export const UUID_TENANT_MODELS: ReadonlySet<string> = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.kind === 'object' && f.type === 'Tenant' && f.relationFromFields?.includes('tenantId')))
    .map((m) => m.name),
);

const BYPASS = 'bypass';
/** Lo que se fija: `bypass` dentro de `runAsSystem`; si no, el tenant (o nada: falla cerrado). */
export function desired(argsTenant: string | undefined, model?: string): string | undefined {
  if (inSystemContext()) return BYPASS;
  const ctx = store.getStore();
  const request = ctx?.tenant;
  // La petición ya sabe su tenant (el de la sesión): una consulta que pida otro es un intento de cruzar tenants, aunque
  // el código la haya armado bien. TenantMembership, Policy y CatalogEntry guardan el UUID del tenant, no el slug: ahí se compara con
  // el UUID de la petición cuando la entrada lo conoce (las rutas autenticadas siempre).
  if (request && argsTenant) {
    const uuidModel = model !== undefined && UUID_TENANT_MODELS.has(model);
    const expected = uuidModel ? ctx?.tenantUuid : request;
    if (expected && argsTenant !== expected) throw new Error('RLS: la consulta pide un tenant distinto al de la petición');
  }
  return argsTenant ?? request;
}

/** Longitud mínima de RLS_SYSTEM_KEY (la misma que exige `prestige_rls.is_system()`). */
export const MIN_SYSTEM_KEY_LENGTH = 32;

/** Llave del modo sistema. Sin ella `runAsSystem` falla aquí, antes de consultar (falla cerrado y con motivo claro). */
function systemKey(): string {
  const key = process.env.RLS_SYSTEM_KEY?.trim() ?? '';
  if (key.length < MIN_SYSTEM_KEY_LENGTH) {
    throw new Error(`RLS: runAsSystem necesita RLS_SYSTEM_KEY (mínimo ${MIN_SYSTEM_KEY_LENGTH} caracteres, registrada con prisma/rls/system-key.sql)`);
  }
  return key;
}

const config = (value: string | undefined) => {
  const bypass = value === BYPASS;
  return Prisma.sql`SELECT set_config('app.tenant', ${bypass ? '' : (value ?? '')}, true), set_config('app.system_key', ${bypass ? systemKey() : ''}, true)`;
};

type TxRunner = Pick<PrismaClient, '$transaction' | '$executeRaw'>;

let rawWarned = false;
/** SQL crudo sin tenant ni `runAsSystem`: con RLS no verá filas. Se avisa una vez para ubicar el punto de llamada. */
function warnRawWithoutTenant(): void {
  if (rawWarned) return;
  rawWarned = true;
  const where = new Error().stack?.split('\n').slice(2, 6).join('\n') ?? '';
  log.warn(`SQL crudo sin tenant de petición ni runAsSystem: con RLS activo no devolverá filas. Envuélvelo en runWithTenant/runAsSystem.\n${where}`);
}

type Hook = { args: unknown; query: (a: never) => Promise<unknown>; __internalParams?: { transaction?: { kind?: string } } };

/** Núcleo común de los ganchos: fija el tenant según el contexto (suelta, transacción interactiva o de lote). */
async function applyRls(base: TxRunner, want: string | undefined, hook: Hook): Promise<unknown> {
  const { args, query } = hook;
  const itx = hook.__internalParams?.transaction;
  if (itx?.kind === 'batch') return query(args as never); // lo fija el envoltorio de `$transaction([...])`
  if (itx) {
    const scope = store.getStore()?.scope;
    if (!scope) return query(args as never);
    if (scope.applied !== want && want !== undefined) {
      // Pasar de un tenant a OTRO es un cruce y se rechaza. Entrar o salir de `runAsSystem` (bypass) es una decisión
      // explícita del código (p. ej. la auditoría deriva el tenant del evento) y sí se permite; el ajuste es local a la
      // transacción y se vuelve a fijar en cada cambio.
      const crossing = scope.applied !== undefined && scope.applied !== BYPASS && want !== BYPASS;
      if (crossing) throw new Error('RLS: no se puede cambiar de tenant dentro de una transacción');
      await applyingConfig.run(true, async () => await scope.tx.$executeRaw(config(want)));
      scope.applied = want;
    }
    return query(args as never);
  }
  const [, result] = await base.$transaction([base.$executeRaw(config(want)), query(args as never)] as never);
  return result;
}

/** Extensión de consultas. `base` es el cliente sin extender (para abrir el lote). */
export function rlsExtension(base: TxRunner) {
  const raw = async (hook: Hook) => {
    if (!rlsEnabled() || applyingConfig.getStore()) return hook.query(hook.args as never);
    const want = desired(undefined);
    if (want === undefined && !hook.__internalParams?.transaction) warnRawWithoutTenant();
    return applyRls(base, want, hook);
  };
  return Prisma.defineExtension({
    name: 'rls',
    query: {
      $queryRaw: ({ args, query, ...rest }) => raw({ args, query, ...rest } as Hook) as never,
      $executeRaw: ({ args, query, ...rest }) => raw({ args, query, ...rest } as Hook) as never,
      $allModels: {
        async $allOperations({ model, args, query, ...rest }) {
          if (!rlsEnabled() || !(tenantModels().has(model) || RLS_CHILD_MODELS.has(model))) return query(args);
          const argsTenant = PLATFORM_SHARED_MODELS.has(model) ? platformAwareTenant(tenantsInArgs(args), store.getStore()?.tenant) : tenantFromArgs(args);
          return applyRls(base, desired(argsTenant, model), { args, query, ...rest } as Hook) as never;
        },
      },
    },
  });
}

/**
 * `$transaction` con el tenant fijado: interactiva (fija la conexión de la transacción y deja el ámbito a las
 * consultas de dentro) o de lote (antepone `set_config`). Sin RLS activo delega tal cual.
 */
export function wrapTransaction<C extends object>(client: C): C {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== '$transaction') return Reflect.get(target, prop, receiver) as unknown;
      const original = (target as unknown as { $transaction: (...a: unknown[]) => Promise<unknown> }).$transaction;
      return (arg: unknown, options?: unknown) => {
        if (!rlsEnabled()) return original.call(target, arg, options);
        if (typeof arg === 'function') {
          return original.call(
            target,
            async (tx: Prisma.TransactionClient) => {
              const scope: Scope = { tx };
              const want = desired(undefined);
              if (want !== undefined) {
                await applyingConfig.run(true, async () => await tx.$executeRaw(config(want)));
                scope.applied = want;
              }
              return store.run({ ...store.getStore(), scope }, async () => await (arg as (t: unknown) => Promise<unknown>)(tx));
            },
            options,
          );
        }
        const want = desired(undefined);
        const stmts = [(target as unknown as TxRunner).$executeRaw(config(want)), ...(arg as unknown[])];
        return original.call(target, stmts, options).then((results) => (results as unknown[]).slice(1));
      };
    },
  });
}

/**
 * Comprueba, al arrancar, que el rol de conexión de verdad queda sujeto a las políticas, que no puede leer las llaves del
 * modo sistema y que RLS_SYSTEM_KEY está registrada (si no, los barridos de sistema no verían nada).
 */
export async function assertRlsEffective(client: Pick<PrismaClient, '$queryRaw'>): Promise<void> {
  if (!rlsEnabled()) return;
  const fail = (message: string) => {
    if (process.env.NODE_ENV === 'production') throw new Error(message);
    log.warn(message);
  };
  // Sin llave no se puede ni preguntar como sistema: se informa y se sigue con la revisión del rol.
  let keyOk = false;
  try {
    const [check] = await runAsSystem('verificación de arranque de RLS', () => client.$queryRaw<{ system: boolean; canRead: boolean }[]>`
      SELECT prestige_rls.is_system() AS system,
             has_table_privilege(current_user, 'prestige_rls.system_key', 'SELECT') AS "canRead"`);
    if (check?.canRead) fail('RLS_ENABLED=true pero el rol de conexión puede leer prestige_rls.system_key: el modo sistema no queda protegido');
    keyOk = Boolean(check?.system);
  } catch (error) {
    log.warn(`No se pudo verificar el modo sistema de RLS: ${(error as Error).message}`);
  }
  if (!keyOk) fail('RLS_ENABLED=true pero RLS_SYSTEM_KEY no está definida o no está registrada en prestige_rls.system_key (prisma/rls/system-key.sql)');
  // Consulta de catálogo (no toca datos de tenant): corre como sistema para no disparar el aviso de SQL crudo sin tenant.
  const rows = await runAsSystem('verificación de arranque de RLS', () => client.$queryRaw<{ bypass: boolean; owner: boolean }[]>`
    SELECT (r.rolsuper OR r.rolbypassrls) AS bypass,
           EXISTS (SELECT 1 FROM pg_class c WHERE c.relname = 'SignatureRequest' AND c.relowner = r.oid) AS owner
    FROM pg_roles r WHERE r.rolname = current_user`);
  const effective = rows[0] && !rows[0].bypass && !rows[0].owner;
  if (effective) return log.log('RLS activo: la app se conecta con un rol sujeto a las políticas');
  fail('RLS_ENABLED=true pero el rol de conexión es dueño de las tablas o tiene BYPASSRLS: las políticas NO se aplican');
}

/** Igual que `runWithTenant` pero síncrona: para envolver la suscripción de un observable (interceptores). */
export function withTenant<T>(tenant: string, fn: () => T, tenantUuid?: string): T {
  return store.run(ctxFor(tenant, tenantUuid), fn);
}
