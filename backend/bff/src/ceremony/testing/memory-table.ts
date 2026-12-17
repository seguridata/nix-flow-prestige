import { randomUUID } from 'node:crypto';

/**
 * Tabla en memoria para pruebas de los servicios de ceremonia: entiende el subconjunto de `where` de Prisma que
 * usan (igualdad, `not`, `gt`, `gte`, `lt`, `in`) y `increment` en `data`. No pretende ser Prisma: solo lo necesario
 * para ejercitar la lógica atómica (verifiedAt/consumedAt, intentos) con filas reales.
 */
type Row = Record<string, unknown>;

function cmp(a: unknown, b: unknown): number {
  const x = a instanceof Date ? a.getTime() : (a as number);
  const y = b instanceof Date ? b.getTime() : (b as number);
  return x < y ? -1 : x > y ? 1 : 0;
}

function matchValue(value: unknown, cond: unknown): boolean {
  if (cond !== null && typeof cond === 'object' && !(cond instanceof Date) && !Buffer.isBuffer(cond) && !Array.isArray(cond)) {
    const c = cond as Record<string, unknown>;
    if ('not' in c && (c.not === null ? value === null || value === undefined : value === c.not)) return false;
    if ('gt' in c && !(value != null && cmp(value, c.gt) > 0)) return false;
    if ('gte' in c && !(value != null && cmp(value, c.gte) >= 0)) return false;
    if ('lt' in c && !(value != null && cmp(value, c.lt) < 0)) return false;
    if ('in' in c && !(c.in as unknown[]).includes(value)) return false;
    return true;
  }
  if (cond === null) return value === null || value === undefined;
  if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
  return value === cond;
}

const OPERATORS = ['not', 'gt', 'gte', 'lt', 'in'];

export function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    // Llave compuesta de Prisma (`tenantId_userId: { tenantId, userId }`).
    if (k.includes('_') && cond && typeof cond === 'object' && !Object.keys(cond).some((x) => OPERATORS.includes(x))) {
      return matches(row, cond as Row);
    }
    return matchValue(row[k], cond);
  });
}

function apply(row: Row, data: Row): Row {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && 'increment' in (v as Row)) row[k] = ((row[k] as number) ?? 0) + ((v as Row).increment as number);
    else row[k] = v;
  }
  return row;
}

export function memoryTable(defaults: Row = {}) {
  const rows: Row[] = [];
  const api = {
    rows,
    create: async ({ data }: { data: Row }) => {
      const row = { id: randomUUID(), createdAt: new Date(), ...defaults, ...data };
      rows.push(row);
      return { ...row };
    },
    findFirst: async ({ where, orderBy }: { where?: Row; orderBy?: unknown } = {}) => {
      // Solo se entiende `{ createdAt: 'desc' }` (lo más reciente primero); lo demás, en orden de alta.
      const newestFirst = (orderBy as { createdAt?: string } | undefined)?.createdAt === 'desc';
      const found = rows.filter((x) => matches(x, where));
      const r = newestFirst ? found.at(-1) : found[0];
      return r ? { ...r } : null;
    },
    findFirstOrThrow: async ({ where }: { where?: Row } = {}) => {
      const r = rows.find((x) => matches(x, where));
      if (!r) throw new Error('No encontrado');
      return { ...r };
    },
    findUnique: async ({ where }: { where: Row }) => {
      const r = rows.find((x) => matches(x, where));
      return r ? { ...r } : null;
    },
    findMany: async ({ where }: { where?: Row; orderBy?: unknown } = {}) =>
      rows.filter((x) => matches(x, where)).sort((a, b) => cmp(b.createdAt, a.createdAt)).map((r) => ({ ...r })),
    count: async ({ where }: { where?: Row } = {}) => rows.filter((x) => matches(x, where)).length,
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hit = rows.filter((x) => matches(x, where));
      hit.forEach((r) => apply(r, data));
      return { count: hit.length };
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      const r = rows.find((x) => matches(x, where));
      if (!r) throw new Error('No encontrado');
      return { ...apply(r, data) };
    },
    upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
      const r = rows.find((x) => matches(x, where));
      if (r) return { ...apply(r, update) };
      const row = { id: randomUUID(), createdAt: new Date(), ...defaults, ...create };
      rows.push(row);
      return { ...row };
    },
    delete: async ({ where }: { where: Row }) => {
      const i = rows.findIndex((x) => matches(x, where));
      if (i < 0) throw new Error('No encontrado');
      return rows.splice(i, 1)[0];
    },
    deleteMany: async ({ where }: { where: Row }) => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], where)) { rows.splice(i, 1); count++; }
      return { count };
    },
  };
  return api;
}
