import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service';
import { MultilateralLedger } from './multilateral.ledger';

const CERTIFICATE = { serialNumber: '01a2b3', subject: 'CN=María', issuer: 'CN=María', notBefore: 'a', notAfter: 'b' };
const key = (r: string, s: string) => `${r}:${s}`;
const T = 'seguridata';

type Row = Record<string, unknown> & { signatureRequestId: string; signerId: string; state: string };

/** Prisma en memoria: solo lo que usa el libro, con la semántica real de `where` por clave y por estado. */
function setup(requests: Record<string, string | null> = { 'sr-1': null }) {
  const rows = new Map<string, Row>();
  const processes = new Map<string, string | null>(Object.entries(requests));
  type Where = { signatureRequestId_signerId: { signatureRequestId: string; signerId: string }; tenantId?: string };
  const at = (where: Where) =>
    key(where.signatureRequestId_signerId.signatureRequestId, where.signatureRequestId_signerId.signerId);
  const prisma = {
    multilateralSignature: {
      findUnique: async ({ where }: { where: Where }) => {
        const row = rows.get(at(where));
        return row && row.tenantId === where.tenantId ? row : null;
      },
      create: async ({ data }: { data: Row }) => {
        // Índice único (signatureRequestId, signerId), como en la base.
        if (rows.has(key(data.signatureRequestId, data.signerId))) throw Object.assign(new Error('unique'), { code: 'P2002' });
        rows.set(key(data.signatureRequestId, data.signerId), { ...data });
        return data;
      },
      update: async ({ where, data }: { where: Where; data: Record<string, unknown> }) => {
        const row = rows.get(at(where))!;
        if (row.tenantId !== where.tenantId) throw new Error('update de otro tenant');
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: { signatureRequestId: string; signerId: string; tenantId: string; state: string }; data: Record<string, unknown> }) => {
        const row = rows.get(key(where.signatureRequestId, where.signerId));
        if (!row || row.state !== where.state || row.tenantId !== where.tenantId) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      deleteMany: async ({ where }: { where: { signatureRequestId: string; signerId: string; tenantId: string; state: string } }) => {
        const k = key(where.signatureRequestId, where.signerId);
        const row = rows.get(k);
        if (row?.state !== where.state || row.tenantId !== where.tenantId) return { count: 0 };
        rows.delete(k);
        return { count: 1 };
      },
      upsert: async ({ where, create, update }: { where: Where; create: Row; update: Record<string, unknown> }) => {
        const existing = rows.get(at(where));
        if (existing && existing.tenantId !== where.tenantId) throw new Error('upsert de otro tenant');
        if (existing) Object.assign(existing, update);
        else rows.set(key(create.signatureRequestId, create.signerId), { ...create });
      },
    },
    signatureRequest: {
      updateMany: async ({ where, data }: { where: { id: string; tenantId: string; multilateralProcessId: null }; data: { multilateralProcessId: string } }) => {
        if (processes.get(where.id) !== null || !processes.has(where.id)) return { count: 0 };
        processes.set(where.id, data.multilateralProcessId);
        return { count: 1 };
      },
      findFirst: async ({ where }: { where: { id: string } }) => ({ multilateralProcessId: processes.get(where.id) ?? null }),
    },
  };
  return { rows, processes, ledger: new MultilateralLedger(prisma as unknown as PrismaService) };
}

const begun = {
  signatureRequestId: 'sr-1',
  signerId: 'maria',
  tenantId: T,
  processId: 'ml-9',
  hash: 'ab'.repeat(32),
  certificateDer: 'REVS',
  certificate: CERTIFICATE,
};
const registered = { signatureRequestId: 'sr-1', signerId: 'maria', tenantId: T, processId: 'ml-9', signatureHash: 'h'.repeat(64), pkcs7: 'UDc=', certificate: CERTIFICATE };

describe('MultilateralLedger — descartar un BEGUN', () => {
  it('borra el BEGUN pero nunca una firma ya registrada', async () => {
    const { ledger } = setup();
    await ledger.recordBegun(begun);
    await ledger.discardBegun('sr-1', 'maria', T);
    await expect(ledger.begun('sr-1', 'maria', T)).resolves.toBeNull();

    await ledger.recordRegistered(registered);
    await ledger.discardBegun('sr-1', 'maria', T);
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.not.toBeNull();
  });
});

describe('MultilateralLedger — pedir el hash (BEGUN)', () => {
  it('begun devuelve null si no hay nada', async () => {
    await expect(setup().ledger.begun('sr-1', 'maria', T)).resolves.toBeNull();
  });

  it('recordBegun guarda hash y certificado y begun los devuelve con la fecha', async () => {
    const { ledger } = setup();
    const before = Date.now();
    await ledger.recordBegun(begun);
    const out = await ledger.begun('sr-1', 'maria', T);
    expect(out).toMatchObject({ processId: 'ml-9', hash: 'ab'.repeat(32), certificateDer: 'REVS', certificate: CERTIFICATE });
    expect(out!.begunAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('un nuevo recordBegun reemplaza el anterior y renueva la fecha', async () => {
    const { ledger, rows } = setup();
    await ledger.recordBegun(begun);
    rows.get('sr-1:maria')!.begunAt = new Date(Date.now() - 3_600_000);
    await ledger.recordBegun({ ...begun, hash: 'cd'.repeat(32) });
    const out = await ledger.begun('sr-1', 'maria', T);
    expect(out!.hash).toBe('cd'.repeat(32));
    expect(Date.now() - out!.begunAt.getTime()).toBeLessThan(60_000);
  });

  it('dos recordBegun simultáneos (doble clic) no fallan con P2002: queda vigente el último hash', async () => {
    const { ledger } = setup();
    await Promise.all([ledger.recordBegun(begun), ledger.recordBegun({ ...begun, hash: 'cd'.repeat(32) })]);
    expect((await ledger.begun('sr-1', 'maria', T))?.hash).toBe('cd'.repeat(32));
  });

  it('recordBegun no pisa una firma ya registrada', async () => {
    const { ledger } = setup();
    await ledger.recordRegistered(registered);
    await ledger.recordBegun(begun);
    await expect(ledger.begun('sr-1', 'maria', T)).resolves.toBeNull();
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.toMatchObject({ signatureHash: 'h'.repeat(64) });
  });
});

describe('MultilateralLedger — firma registrada (REGISTERED)', () => {
  it('registered devuelve null si no hay fila o si solo se pidió el hash', async () => {
    const { ledger } = setup();
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.toBeNull();
    await ledger.recordBegun(begun);
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.toBeNull();
  });

  it('recordRegistered convierte el BEGUN en REGISTERED con PKCS#7, hash y certificado', async () => {
    const { ledger } = setup();
    await ledger.recordBegun(begun);
    await ledger.recordRegistered(registered);
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.toEqual({
      processId: 'ml-9',
      signatureHash: 'h'.repeat(64),
      pkcs7: 'UDc=',
      certificate: CERTIFICATE,
      // El certificado del BEGUN se conserva para consultar su revocación (OCSP) al cerrar la firma.
      certificateDer: 'REVS',
    });
    await expect(ledger.begun('sr-1', 'maria', T)).resolves.toBeNull();
  });

  it('recordRegistered sin BEGUN previo crea la fila, y repetirlo no pisa la existente', async () => {
    const { ledger } = setup();
    await ledger.recordRegistered(registered);
    await ledger.recordRegistered({ ...registered, signatureHash: 'z'.repeat(64) });
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.toMatchObject({ signatureHash: 'h'.repeat(64) });
  });
});

describe('MultilateralLedger — aislamiento por tenant (ADR-004)', () => {
  const OTRO = 'otro-tenant';

  it('un tenant no ve el BEGUN ni la firma registrada de otro', async () => {
    const { ledger } = setup();
    await ledger.recordBegun(begun);
    await expect(ledger.begun('sr-1', 'maria', OTRO)).resolves.toBeNull();
    await ledger.recordRegistered(registered);
    await expect(ledger.registered('sr-1', 'maria', OTRO)).resolves.toBeNull();
    await expect(ledger.registered('sr-1', 'maria', T)).resolves.not.toBeNull();
  });

  it('un tenant ajeno no puede descartar ni convertir el BEGUN de otro', async () => {
    const { ledger } = setup();
    await ledger.recordBegun(begun);
    await ledger.discardBegun('sr-1', 'maria', OTRO);
    await expect(ledger.begun('sr-1', 'maria', T)).resolves.not.toBeNull();
    await expect(ledger.recordRegistered({ ...registered, tenantId: OTRO })).rejects.toThrow(/otro tenant/);
    await expect(ledger.begun('sr-1', 'maria', T)).resolves.not.toBeNull();
  });

  it('toda fila nueva queda marcada con el tenant', async () => {
    const { ledger, rows } = setup();
    await ledger.recordBegun(begun);
    expect(rows.get('sr-1:maria')!.tenantId).toBe(T);
  });
});

describe('MultilateralLedger.recordProcess', () => {
  it('guarda el proceso acotado por tenant y devuelve ese mismo id', async () => {
    const { ledger, processes } = setup();
    await expect(ledger.recordProcess('sr-1', 'seguridata', 'ml-9')).resolves.toBe('ml-9');
    expect(processes.get('sr-1')).toBe('ml-9');
  });

  it('si otra petición ya guardó un proceso, devuelve el ganador y no lo pisa', async () => {
    const { ledger, processes } = setup({ 'sr-1': 'ml-ganador' });
    await expect(ledger.recordProcess('sr-1', 'seguridata', 'ml-perdedor')).resolves.toBe('ml-ganador');
    expect(processes.get('sr-1')).toBe('ml-ganador');
  });
});
