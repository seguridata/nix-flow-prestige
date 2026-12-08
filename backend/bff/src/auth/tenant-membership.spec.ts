import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { desired, runWithTenant } from '../prisma/rls';
import { TenantContextGuard } from './tenant-context.guard';
import { resolveTenantMembership, type MembershipRow } from './tenant-membership';

const rows: MembershipRow[] = [
  { tenantId: 'uuid-a', roles: ['admin', 'sender', 'signer'], tenant: { id: 'uuid-a', slug: 'acme', active: true } },
  { tenantId: 'uuid-b', roles: ['signer'], tenant: { id: 'uuid-b', slug: 'beta', active: true } },
  { tenantId: 'uuid-c', roles: ['admin'], tenant: { id: 'uuid-c', slug: 'cerrado', active: false } },
];
const prisma = (list: MembershipRow[]) => ({ tenantMembership: { findMany: async () => list } });

describe('resolveTenantMembership — roles por tenant', () => {
  it('recorta los roles del token a los que concede la membresía de ese tenant', async () => {
    const tokenRoles = ['admin', 'sender', 'signer', 'offline_access'];
    expect(await resolveTenantMembership(prisma(rows), ['ana'], 'acme', tokenRoles)).toEqual({ slug: 'acme', id: 'uuid-a', roles: ['admin', 'sender', 'signer'] });
    // Admin en acme NO es admin en beta: ahí solo firma.
    expect(await resolveTenantMembership(prisma(rows), ['ana'], 'beta', tokenRoles)).toEqual({ slug: 'beta', id: 'uuid-b', roles: ['signer'] });
    // Un rol que la membresía concede pero el token no trae tampoco vale.
    expect((await resolveTenantMembership(prisma(rows), ['ana'], 'acme', ['signer']))?.roles).toEqual(['signer']);
  });

  it('acepta el tenant por slug o UUID y rechaza el inactivo', async () => {
    expect((await resolveTenantMembership(prisma(rows), ['ana'], 'uuid-b', ['signer']))?.slug).toBe('beta');
    expect(await resolveTenantMembership(prisma(rows), ['ana'], 'cerrado', ['admin'])).toBeUndefined();
    expect(await resolveTenantMembership(prisma(rows), ['ana'], 'otro', ['admin'])).toBeUndefined();
    expect(await resolveTenantMembership(prisma([]), ['ana'], 'acme', ['admin'])).toBeNull();
  });

  it('une los roles de las dos filas del mismo usuario (username y sub) en el mismo tenant', async () => {
    const dup: MembershipRow[] = [
      { tenantId: 'uuid-a', roles: ['signer'], tenant: { id: 'uuid-a', slug: 'acme', active: true } },
      { tenantId: 'uuid-a', roles: ['sender'], tenant: { id: 'uuid-a', slug: 'acme', active: true } },
    ];
    expect((await resolveTenantMembership(prisma(dup), ['ana', 'sub-1'], 'acme', ['sender', 'signer', 'admin']))?.roles).toEqual(['sender', 'signer']);
  });
});

describe('TenantContextGuard — roles efectivos del tenant elegido', () => {
  const run = async (header: string | undefined) => {
    const req = { user: { actorId: 'ana', sub: 's', tenantId: 'acme', roles: ['admin', 'sender', 'signer'] }, headers: header ? { 'x-tenant-id': header } : {} };
    const reflector = { getAllAndOverride: () => false } as unknown as Reflector;
    const context = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) } as never;
    await new TenantContextGuard(reflector, prisma(rows) as never).canActivate(context);
    return req.user as typeof req.user & { tenantUuid?: string };
  };

  it('al cambiar a otro tenant pierde los roles que solo tiene en el primero', async () => {
    expect(await run(undefined)).toMatchObject({ tenantId: 'acme', tenantUuid: 'uuid-a', roles: ['admin', 'sender', 'signer'] });
    expect(await run('beta')).toMatchObject({ tenantId: 'beta', tenantUuid: 'uuid-b', roles: ['signer'] });
  });

  it('tenant inactivo o ajeno: 403', async () => {
    await expect(run('cerrado')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(run('otro')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('RLS — TenantMembership y Policy se comparan con el UUID de la petición', () => {
  it('rechaza el UUID de otro tenant y acepta el propio', async () => {
    await runWithTenant('acme', async () => {
      expect(desired('uuid-a', 'TenantMembership')).toBe('uuid-a');
      expect(() => desired('uuid-b', 'TenantMembership')).toThrow(/tenant distinto/);
      expect(() => desired('uuid-b', 'Policy')).toThrow(/tenant distinto/);
      expect(() => desired('beta', 'Document')).toThrow(/tenant distinto/);
    }, 'uuid-a');
  });

  it('sin UUID conocido (entrada pública) conserva el comportamiento anterior', async () => {
    await runWithTenant('acme', async () => {
      expect(desired('uuid-b', 'TenantMembership')).toBe('uuid-b');
    });
  });

  it('cambiar de tenant descarta el UUID del anterior', async () => {
    await runWithTenant('acme', async () => {
      await runWithTenant('beta', async () => {
        expect(desired('uuid-a', 'TenantMembership')).toBe('uuid-a');
      });
    }, 'uuid-a');
  });
});
