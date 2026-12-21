import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PlatformUsersService, type Caller } from './platform-users.service';

const ADMIN: Caller = { actorId: 'dave', actorName: 'Dave', sub: 'sub-dave', tenantId: 'acme', tenantUuid: 'uuid-acme' };

function membership(userId: string, roles: string[], extra: Record<string, unknown> = {}) {
  return { id: `m-${userId}`, tenantId: 'uuid-acme', userId, name: null, email: null, roles, active: true, createdAt: new Date('2026-12-01'), updatedAt: new Date(), ...extra };
}

function make(opts: { rows?: any[]; others?: any[]; accounts?: any[]; enabled?: boolean; realmRoles?: string[] } = {}) {
  const rows = opts.rows ?? [];
  const prisma = {
    tenantMembership: {
      findMany: vi.fn(async (args: any) => (args.where?.NOT ? (opts.others ?? []) : rows)),
      findUnique: vi.fn(async (args: any) => rows.find((r) => r.userId === args.where.tenantId_userId.userId) ?? null),
      count: vi.fn(async (args: any) => (args.where?.NOT ? (opts.others ?? []).length : 0)),
      upsert: vi.fn(async (args: any) => ({ ...membership(args.where.tenantId_userId.userId, []), ...args.create, ...(rows.find((r) => r.userId === args.where.tenantId_userId.userId) ? args.update : {}) })),
      update: vi.fn(async () => ({})),
    },
  };
  const kc = {
    enabled: opts.enabled ?? true,
    listTenantUsers: vi.fn(async () => opts.accounts ?? []),
    findByUsername: vi.fn(async (u: string) => (opts.accounts ?? []).find((a) => a.username === u) ?? null),
    usernameExists: vi.fn(async () => false),
    createUser: vi.fn(async () => ({ id: 'kc-new' })),
    deleteUser: vi.fn(async () => undefined),
    realmRoles: vi.fn(async () => opts.realmRoles ?? []),
    addRealmRoles: vi.fn(async () => undefined),
    removeRealmRoles: vi.fn(async () => undefined),
    enableUser: vi.fn(async () => undefined),
    disableUser: vi.fn(async () => undefined),
  };
  const audit = { append: vi.fn(async () => ({})) };
  const quotas = { assertCanAddMember: vi.fn(async () => undefined) };
  const tenantIds = { toId: vi.fn(async () => 'uuid-acme') };
  const svc = new PlatformUsersService(prisma as any, tenantIds as any, kc as any, audit as any, quotas as any);
  return { svc, prisma, kc, audit, quotas };
}

describe('PlatformUsersService', () => {
  it('lista membresías con el estado de su cuenta y agrega las cuentas del tenant que no tienen acceso', async () => {
    const { svc } = make({
      rows: [membership('dave', ['admin', 'sender']), membership('olga', ['rh'], { active: false })],
      accounts: [
        { id: 'k1', username: 'dave', enabled: true },
        { id: 'k2', username: 'olga', enabled: false },
        { id: 'k3', username: 'juan', firstName: 'Juanito', lastName: 'Pérez', email: 'juan@correo.com', enabled: true },
      ],
    });
    const { users } = await svc.list(ADMIN);
    expect(users.map((u) => [u.userId, u.member, u.active, u.accountEnabled])).toEqual([
      ['dave', true, true, true],
      ['olga', true, false, false],
      ['juan', false, false, true],
    ]);
    expect(users[0]).toMatchObject({ roles: ['sender', 'admin'], isSelf: true });
    expect(users[2].name).toBe('Juanito Pérez');
  });

  it('si Keycloak no responde, la lista sale igual desde las membresías', async () => {
    const { svc, kc } = make({ rows: [membership('dave', ['admin'])] });
    kc.listTenantUsers.mockRejectedValueOnce(new Error('caído'));
    const { users } = await svc.list(ADMIN);
    expect(users).toHaveLength(1);
    expect(users[0].accountEnabled).toBeNull();
  });

  it('invitar crea la cuenta con los roles elegidos, su membresía y lo audita', async () => {
    const { svc, kc, prisma, audit, quotas } = make();
    const view = await svc.invite(ADMIN, { fullName: 'Maya Pamela Pérez López', email: 'Maya@Acme.mx', roles: ['rh', 'signer'] });
    expect(quotas.assertCanAddMember).toHaveBeenCalled();
    expect(kc.createUser).toHaveBeenCalledWith(expect.objectContaining({ email: 'maya@acme.mx', tenant: 'acme' }), ['signer', 'rh']);
    const created = (prisma.tenantMembership.upsert.mock.calls[0] as any)[0].create;
    expect(created).toMatchObject({ tenantId: 'uuid-acme', roles: ['signer', 'rh'], active: true });
    expect(view).toMatchObject({ member: true, active: true, roles: ['signer', 'rh'] });
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_INVITED', tenantId: 'acme' }));
  });

  it('si la membresía no se guarda, borra la cuenta recién creada', async () => {
    const { svc, kc, prisma } = make();
    prisma.tenantMembership.upsert.mockRejectedValueOnce(new Error('db'));
    await expect(svc.invite(ADMIN, { fullName: 'Maya Pérez', email: 'maya@acme.mx', roles: ['signer'] })).rejects.toThrow('db');
    expect(kc.deleteUser).toHaveBeenCalledWith('kc-new');
  });

  it('no deja dar platform_admin ni invitar sin roles, ni invitar si Keycloak no está configurado', async () => {
    const { svc } = make();
    await expect(svc.invite(ADMIN, { fullName: 'Maya Pérez', email: 'maya@acme.mx', roles: ['platform_admin'] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.invite(ADMIN, { fullName: 'Maya Pérez', email: 'maya@acme.mx', roles: [] })).rejects.toBeInstanceOf(BadRequestException);
    const off = make({ enabled: false }).svc;
    await expect(off.invite(ADMIN, { fullName: 'Maya Pérez', email: 'maya@acme.mx', roles: ['signer'] })).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('cambiar roles agrega y quita en Keycloak, pero conserva los que otro tenant concede', async () => {
    const { svc, kc, audit } = make({
      rows: [membership('olga', ['rh', 'auditor'])],
      accounts: [{ id: 'k2', username: 'olga', enabled: true, attributes: { tenant: ['acme'] } }],
      realmRoles: ['rh', 'auditor', 'offline_access'],
      others: [{ roles: ['auditor'] }],
    });
    await svc.setRoles(ADMIN, 'olga', ['sender']);
    expect(kc.addRealmRoles).toHaveBeenCalledWith('k2', ['sender']);
    expect(kc.removeRealmRoles).toHaveBeenCalledWith('k2', ['rh']);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'USER_ROLES_CHANGED', payload: { userId: 'olga', before: ['rh', 'auditor'], after: ['sender'] } }),
    );
  });

  it('dar roles a una cuenta del tenant sin membresía le da acceso', async () => {
    const { svc, prisma, audit } = make({ accounts: [{ id: 'k3', username: 'juan', enabled: true, attributes: { tenant: ['acme'] } }] });
    const view = await svc.setRoles(ADMIN, 'juan', ['signer']);
    expect(prisma.tenantMembership.upsert).toHaveBeenCalled();
    expect(view.member).toBe(true);
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_ACCESS_GRANTED' }));
  });

  it('no toca cuentas de otro tenant', async () => {
    const { svc } = make({ accounts: [{ id: 'k9', username: 'ajeno', enabled: true, attributes: { tenant: ['otro'] } }] });
    await expect(svc.setRoles(ADMIN, 'ajeno', ['signer'])).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un admin no puede quitarse su rol de admin ni desactivarse', async () => {
    const { svc } = make({ rows: [membership('dave', ['admin'])] });
    await expect(svc.setRoles(ADMIN, 'dave', ['sender'])).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.setActive(ADMIN, 'dave', false)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('desactivar deshabilita la cuenta solo si no tiene otro tenant activo', async () => {
    const solo = make({ rows: [membership('olga', ['rh'])], accounts: [{ id: 'k2', username: 'olga', enabled: true }] });
    await solo.svc.setActive(ADMIN, 'olga', false);
    expect(solo.kc.disableUser).toHaveBeenCalledWith('k2');
    expect(solo.prisma.tenantMembership.update).toHaveBeenCalledWith(expect.objectContaining({ data: { active: false } }));
    expect(solo.audit.append).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_DISABLED' }));

    const shared = make({ rows: [membership('olga', ['rh'])], accounts: [{ id: 'k2', username: 'olga', enabled: true }], others: [{ roles: ['rh'] }] });
    await shared.svc.setActive(ADMIN, 'olga', false);
    expect(shared.kc.disableUser).not.toHaveBeenCalled();
  });

  it('reactivar habilita la cuenta y revisa la cuota', async () => {
    const { svc, kc, quotas } = make({ rows: [membership('olga', ['rh'], { active: false })], accounts: [{ id: 'k2', username: 'olga', enabled: false }] });
    await svc.setActive(ADMIN, 'olga', true);
    expect(quotas.assertCanAddMember).toHaveBeenCalledWith('acme', 'olga', true);
    expect(kc.enableUser).toHaveBeenCalledWith('k2');
  });
});
