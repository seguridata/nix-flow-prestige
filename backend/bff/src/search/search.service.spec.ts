import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { SearchService } from './search.service';
import { parseSearch } from './search-query';

const NOW = new Date('2026-12-16T16:00:00Z');

function make() {
  const docFind = vi.fn(async (_a: unknown) => [] as unknown[]);
  const signerFind = vi.fn(async (_a: unknown) => [] as unknown[]);
  const onbFind = vi.fn(async (_a: unknown) => [] as unknown[]);
  const prisma = { document: { findMany: docFind }, signer: { findMany: signerFind }, onboardingCase: { findMany: onbFind } } as unknown as PrismaService;
  return { svc: new SearchService(prisma), docFind, signerFind, onbFind };
}

const json = (v: unknown) => JSON.stringify(v);
const signerUser = { actorId: 'olga', roles: ['signer'] };
const admin = { actorId: 'dave', roles: ['admin'] };

describe('SearchService: alcance', () => {
  it('sin tenant no consulta nada (falla cerrado)', async () => {
    const { svc, docFind, signerFind } = make();
    const r = await svc.search('', admin, { q: 'factura', now: NOW });
    expect(r.documentos).toEqual([]);
    expect(docFind).not.toHaveBeenCalled();
    expect(signerFind).not.toHaveBeenCalled();
  });

  it('el tenant va siempre en el where de documentos, firmantes y altas', async () => {
    const { svc, docFind, signerFind, onbFind } = make();
    await svc.search('acme', { actorId: 'dave', roles: ['admin', 'rh'] }, { q: 'olga', now: NOW });
    expect((docFind.mock.calls[0][0] as { where: { AND: unknown[] } }).where.AND[0]).toEqual({ tenantId: 'acme' });
    expect(signerFind.mock.calls[0][0]).toMatchObject({ where: { signatureRequest: { tenantId: 'acme' } } });
    expect(onbFind.mock.calls[0][0]).toMatchObject({ where: { tenantId: 'acme' } });
  });

  it('un firmante solo ve expedientes visibles y solicitudes donde participa', () => {
    const { svc } = make();
    const w = json(svc.documentWhere('acme', signerUser, parseSearch('firmado:2026', { now: NOW })));
    expect(w).toContain('"ownerId":"olga"');
    expect(w).toContain('"requestedBy":"olga"');
    expect(w).toContain('"signerId":"olga"');
  });

  it('admin/sender/auditor ven todo el tenant (sin filtro de participación)', () => {
    const { svc } = make();
    for (const roles of [['admin'], ['sender'], ['auditor']]) {
      const w = json(svc.documentWhere('acme', { actorId: 'dave', roles }, parseSearch('firmado:2026', { now: NOW })));
      expect(w).not.toContain('"ownerId":"dave"');
      expect(w).not.toContain('"requestedBy":"dave"');
    }
  });

  it('las altas de identidad solo se buscan para rh/admin', async () => {
    const { svc, onbFind } = make();
    await svc.search('acme', { actorId: 'x', roles: ['sender'] }, { q: 'olga', now: NOW });
    expect(onbFind).not.toHaveBeenCalled();
  });
});

describe('SearchService: criterios', () => {
  it('"lo que Olga firmó en 2026": firmante y fecha en el MISMO firmante', () => {
    const { svc } = make();
    const w = svc.documentWhere('acme', admin, parseSearch('firmante:olga firmado:2026', { now: NOW })) as { AND: Record<string, unknown>[] };
    const req = w.AND.find((x) => 'signatureRequests' in x) as { signatureRequests: { some: { AND: unknown[] } } };
    expect(req.signatureRequests.some.AND).toHaveLength(1);
    expect(json(req.signatureRequests.some.AND[0])).toContain('"status":"FIRMADO"');
    expect(json(req.signatureRequests.some.AND[0])).toContain('"contains":"olga"');
  });

  it('el folio PRS-000156 busca la solicitud con ese folio, dentro del alcance de quien busca', () => {
    const { svc } = make();
    const w = json(svc.documentWhere('acme', signerUser, parseSearch('PRS-000156', { now: NOW })));
    expect(w).toContain('"folio":156');
    expect(w).toContain('"signerId":"olga"');
    expect(json(svc.documentWhere('acme', admin, parseSearch('contrato', { now: NOW })))).not.toContain('"folio"');
  });

  it('estado y método los cumple una misma solicitud', () => {
    const { svc } = make();
    const w = svc.documentWhere('acme', admin, parseSearch('estado:completada metodo:passkey', { now: NOW })) as { AND: Record<string, unknown>[] };
    const req = w.AND.find((x) => 'signatureRequests' in x) as { signatureRequests: { some: { AND: unknown[] } } };
    expect(req.signatureRequests.some.AND).toEqual([{ methods: { hasSome: ['PASSKEY'] } }, { status: { in: ['COMPLETADA'] } }]);
  });

  it('sin-enviar = sin ninguna solicitud', () => {
    const { svc } = make();
    const w = svc.documentWhere('acme', admin, parseSearch('estado:sin-enviar', { now: NOW })) as { AND: unknown[] };
    expect(w.AND).toContainEqual({ signatureRequests: { none: {} } });
  });

  it('por defecto excluye anexos; cada palabra libre es un AND', () => {
    const { svc } = make();
    const w = svc.documentWhere('acme', admin, parseSearch('contrato marco', { now: NOW })) as { AND: unknown[] };
    expect(w.AND).toContainEqual({ attachmentKey: null });
    expect(w.AND.filter((x) => json(x).includes('"filename"'))).toHaveLength(2);
  });

  it('pagina con cursor y limita el tamaño', async () => {
    const { svc, docFind } = make();
    await svc.search('acme', admin, { q: '', limit: 500, cursor: 'doc-9', now: NOW });
    expect(docFind.mock.calls[0][0]).toMatchObject({ take: 51, cursor: { id: 'doc-9' }, skip: 1 });
  });
});

describe('SearchService: facetas', () => {
  function makeFacets() {
    const count = vi.fn(async (_a: unknown) => 3);
    const groupBy = vi.fn(async (_a: unknown) => [{ name: 'Olga Ruiz', _count: { _all: 4 } }, { name: null, _count: { _all: 9 } }]);
    const prisma = { document: { count }, signer: { groupBy } } as unknown as PrismaService;
    return { svc: new SearchService(prisma), count, groupBy };
  }
  const wheres = (count: ReturnType<typeof vi.fn>) => count.mock.calls.map((c) => json((c[0] as { where: unknown }).where));

  it('sin tenant no consulta nada', async () => {
    const { svc, count, groupBy } = makeFacets();
    const r = await svc.facets('', admin, { q: 'factura', now: NOW });
    expect(r.total).toBe(0);
    expect(count).not.toHaveBeenCalled();
    expect(groupBy).not.toHaveBeenCalled();
  });

  it('cada conteo lleva el tenant y el alcance de quien busca', async () => {
    const { svc, count, groupBy } = makeFacets();
    await svc.facets('acme', signerUser, { q: 'factura', now: NOW });
    for (const w of wheres(count)) {
      expect(w).toContain('{"tenantId":"acme"}');
      expect(w).toContain('"ownerId":"olga"');
    }
    expect(json(groupBy.mock.calls[0][0])).toContain('"tenantId":"acme"');
  });

  it('la faceta de estado ignora el estado elegido (disyuntiva) y el total lo respeta', async () => {
    const { svc, count } = makeFacets();
    await svc.facets('acme', admin, { q: 'estado:completada', now: NOW });
    const all = wheres(count);
    expect(all[0]).toContain('"in":["COMPLETADA"]');
    const estado = all.slice(1, 7);
    expect(estado.filter((w) => w.includes('"in":["COMPLETADA"]'))).toHaveLength(1);
    expect(estado.some((w) => w.includes('"in":["EN_FIRMA"]'))).toBe(true);
  });

  it('da 12 meses terminando en el actual, en hora de México, y descarta firmantes sin nombre', async () => {
    const { svc } = makeFacets();
    const r = await svc.facets('acme', admin, { q: '', now: NOW });
    expect(r.firmado).toHaveLength(12);
    expect(r.firmado[0].mes).toBe('2026-01');
    expect(r.firmado[11].mes).toBe('2026-12');
    expect(r.firmantes).toEqual([{ valor: 'Olga Ruiz', etiqueta: 'Olga Ruiz', n: 4 }]);
    expect(r.estado.map((e) => e.valor)).toContain('sin-enviar');
  });
});
