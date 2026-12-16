import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CasesService } from '../cases/cases.service';
import { assertCanViewCase, caseVisibleWhere, restrictsCases } from './request-visibility';

describe('Expedientes y documentos: cada quien ve lo suyo (sender/admin/auditor, el tenant)', () => {
  it('solo restringe peticiones con roles y sin rol amplio', () => {
    expect(restrictsCases(undefined)).toBe(false);
    expect(restrictsCases({ actorId: 'x' })).toBe(false); // llamada interna
    expect(restrictsCases({ actorId: 'x', roles: ['signer'] })).toBe(true);
    for (const r of ['sender', 'admin', 'auditor']) expect(restrictsCases({ actorId: 'x', roles: [r] })).toBe(false);
  });

  it('expediente visible: dueño, sin dueño (como Drive) o con una solicitud en la que participa', () => {
    const w = JSON.stringify(caseVisibleWhere('luis'));
    expect(w).toContain('"ownerId":"luis"');
    expect(w).toContain('"ownerId":null');
    expect(w).toContain('"requestedBy":"luis"');
    expect(w).toContain('"delegatedTo":"luis"');
  });

  it('404 si un firmante pide un expediente ajeno', async () => {
    const prisma = { case: { findFirst: vi.fn(async () => null) } } as never;
    await expect(assertCanViewCase(prisma, 'c1', 'acme', { actorId: 'luis', roles: ['signer'] })).rejects.toBeInstanceOf(NotFoundException);
    await expect(assertCanViewCase(prisma, 'c1', 'acme', { actorId: 'ana', roles: ['admin'] })).resolves.toBeUndefined();
  });

  it('GET /cases de un firmante filtra por tenant y visibilidad', async () => {
    const findMany = vi.fn(async () => []);
    const svc = new CasesService({ case: { findMany } } as never);
    await svc.list('acme', undefined, { actorId: 'luis', roles: ['signer'] });
    expect(findMany.mock.calls[0]![0]).toMatchObject({ where: { tenantId: 'acme', ...caseVisibleWhere('luis') } });
    await svc.list('acme', undefined, { actorId: 'ana', roles: ['sender'] });
    expect((findMany.mock.calls[1]![0] as { where: unknown }).where).toEqual({ tenantId: 'acme' });
  });
});
