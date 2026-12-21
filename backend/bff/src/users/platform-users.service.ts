import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { TenantMembership } from '@prisma/client';
import { AuditChainService } from '../collaboration/audit-chain.service';
import { AccountConflictError, KeycloakAdminService, type KeycloakAccount } from '../onboarding/keycloak-admin.service';
import { pickUsername, splitNames } from '../onboarding/username';
import { PrismaService } from '../prisma/prisma.service';
import { runAsSystem } from '../prisma/tenant-guard';
import { TenantIdResolver } from '../prisma/tenant-id-resolver';
import { TenantQuotaService } from '../tenant-quotas/tenant-quota.service';

/**
 * Roles que un administrador del tenant puede dar desde la app. `platform_admin` (operador de SeguriData)
 * nunca se da ni se quita desde aquí.
 */
export const ASSIGNABLE_ROLES = ['signer', 'sender', 'rh', 'auditor', 'admin'] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export interface Caller {
  actorId: string;
  actorName?: string;
  sub?: string;
  /** Slug del tenant de la petición. */
  tenantId: string;
  tenantUuid?: string;
}

export interface PlatformUserView {
  /** Identidad con la que entra (preferred_username): la llave de la membresía. */
  userId: string;
  name: string | null;
  email: string | null;
  roles: string[];
  /** Activo en este espacio de trabajo (membresía). */
  active: boolean;
  /** `false` = la cuenta existe en Keycloak para este tenant pero no tiene membresía: no puede entrar. */
  member: boolean;
  /** Estado de la cuenta en Keycloak; `null` si no se pudo consultar o no hay cuenta. */
  accountEnabled: boolean | null;
  createdAt: string | null;
  isSelf: boolean;
}

const sortRoles = (roles: string[]) =>
  [...new Set(roles)].sort((a, b) => ASSIGNABLE_ROLES.indexOf(a as AssignableRole) - ASSIGNABLE_ROLES.indexOf(b as AssignableRole));

function cleanRoles(roles: unknown): AssignableRole[] {
  if (!Array.isArray(roles)) throw new BadRequestException('Indica al menos un rol');
  const out = [...new Set(roles.map(String))];
  const invalid = out.filter((r) => !(ASSIGNABLE_ROLES as readonly string[]).includes(r));
  if (invalid.length) throw new BadRequestException(`Rol no permitido: ${invalid.join(', ')}`);
  if (out.length === 0) throw new BadRequestException('Indica al menos un rol');
  return sortRoles(out) as AssignableRole[];
}

const fullName = (a: Pick<KeycloakAccount, 'firstName' | 'lastName'>) =>
  [a.firstName, a.lastName].filter(Boolean).join(' ').trim() || null;

/**
 * Usuarios de la plataforma de un tenant: la cuenta en Keycloak (con quién entra y sus roles del realm) más la
 * membresía del tenant (qué roles valen AQUÍ). Los roles efectivos son la intersección de ambos
 * (`resolveTenantMembership`), así que dar un rol actualiza los dos lados.
 *
 * Los roles del realm son globales: al quitar uno, solo se quita de Keycloak si ninguna otra membresía activa de
 * esa persona lo concede, y una cuenta solo se deshabilita en Keycloak si ya no tiene membresías activas.
 */
@Injectable()
export class PlatformUsersService {
  private readonly log = new Logger(PlatformUsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantIds: TenantIdResolver,
    @Optional() private readonly accounts?: KeycloakAdminService,
    @Optional() private readonly audit?: AuditChainService,
    @Optional() private readonly quotas?: TenantQuotaService,
  ) {}

  get accountsEnabled(): boolean {
    return Boolean(this.accounts?.enabled);
  }

  private async tenantUuid(caller: Caller): Promise<string> {
    const id = caller.tenantUuid ?? (await this.tenantIds.toId(caller.tenantId));
    if (!id) throw new NotFoundException('Tenant no encontrado');
    return id;
  }

  private isSelf(caller: Caller, userId: string): boolean {
    const me = [caller.actorId, caller.sub].filter(Boolean).map((v) => v!.toLowerCase());
    return me.includes(userId.toLowerCase());
  }

  private async record(caller: Caller, action: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await this.audit?.append({ actorId: caller.actorId, actorName: caller.actorName, action, tenantId: caller.tenantId, payload });
    } catch (e) {
      // El cambio ya está hecho en Keycloak y en la membresía: no se revierte por la auditoría, queda en el log.
      this.log.error(`Auditoría de ${action} falló en ${caller.tenantId}: ${(e as Error).message}`);
    }
  }

  async list(caller: Caller): Promise<{ accountsEnabled: boolean; roles: readonly string[]; users: PlatformUserView[] }> {
    const tenantId = await this.tenantUuid(caller);
    const memberships = await this.prisma.tenantMembership.findMany({ where: { tenantId }, orderBy: [{ userId: 'asc' }] });
    let accounts: KeycloakAccount[] | null = null;
    if (this.accountsEnabled) {
      accounts = await this.accounts!.listTenantUsers(caller.tenantId).catch((e: unknown) => {
        this.log.warn(`No se pudieron listar cuentas de ${caller.tenantId}: ${String(e)}`);
        return null;
      });
    }
    const byName = new Map((accounts ?? []).map((a) => [a.username.toLowerCase(), a]));
    const users: PlatformUserView[] = memberships.map((m) => {
      const account = byName.get(m.userId.toLowerCase()) ?? null;
      byName.delete(m.userId.toLowerCase());
      return {
        userId: m.userId,
        name: m.name ?? (account ? fullName(account) : null),
        email: m.email ?? account?.email ?? null,
        roles: sortRoles(m.roles),
        active: m.active,
        member: true,
        accountEnabled: account ? account.enabled : null,
        createdAt: m.createdAt.toISOString(),
        isSelf: this.isSelf(caller, m.userId),
      };
    });
    // Cuentas de este tenant sin membresía (p. ej. creadas por un alta): existen pero no pueden entrar aquí.
    for (const account of byName.values()) {
      users.push({
        userId: account.username,
        name: fullName(account),
        email: account.email ?? null,
        roles: [],
        active: false,
        member: false,
        accountEnabled: account.enabled,
        createdAt: account.createdTimestamp ? new Date(account.createdTimestamp).toISOString() : null,
        isSelf: this.isSelf(caller, account.username),
      });
    }
    return { accountsEnabled: this.accountsEnabled, roles: ASSIGNABLE_ROLES, users };
  }

  /** Crea la cuenta en Keycloak (contraseña temporal) y su membresía con los roles elegidos. */
  async invite(caller: Caller, body: { fullName: string; email: string; roles: unknown }): Promise<PlatformUserView> {
    if (!this.accountsEnabled) throw new ServiceUnavailableException('La creación de cuentas no está configurada en este servidor');
    const name = body.fullName?.trim();
    const email = body.email?.trim().toLowerCase();
    if (!name || name.length < 2) throw new BadRequestException('Escribe el nombre completo');
    if (!email || !/.+@.+\..+/.test(email)) throw new BadRequestException('Escribe un correo válido');
    const roles = cleanRoles(body.roles);
    const tenantId = await this.tenantUuid(caller);

    const { given, surnames } = splitNames({ fullName: name });
    const taken = new Set<string>();
    let created: { id: string; username: string } | undefined;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const username = await pickUsername({ fullName: name }, async (u) => {
        if (taken.has(u)) return true;
        const [members, exists] = await Promise.all([
          runAsSystem('Usuarios: comprobar que el nombre de usuario no exista en ningún tenant', () =>
            this.prisma.tenantMembership.count({ where: { userId: { equals: u, mode: 'insensitive' } } }),
          ),
          this.accounts!.usernameExists(u),
        ]);
        return members > 0 || exists;
      });
      // El usuario no cuenta contra la cuota hasta tener membresía: se revisa antes de crear la cuenta.
      if (attempt === 0) await this.quotas?.assertCanAddMember(caller.tenantId, username, true);
      try {
        const { id } = await this.accounts!.createUser(
          { username, email, firstName: given.join(' ') || name, lastName: surnames.join(' '), tenant: caller.tenantId },
          [...roles],
        );
        created = { id, username };
      } catch (error) {
        if (error instanceof AccountConflictError && error.field === 'username') {
          taken.add(username);
          continue;
        }
        if (error instanceof AccountConflictError) {
          throw new ConflictException({ error: 'ACCOUNT_EMAIL_EXISTS', message: 'Ya existe una cuenta con ese correo.' });
        }
        throw error;
      }
    }
    if (!created) throw new ConflictException('No se encontró un nombre de usuario libre; intenta de nuevo');

    let membership: TenantMembership;
    try {
      membership = await this.prisma.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: created.username } },
        create: { tenantId, userId: created.username, name, email, roles, active: true },
        update: { name, email, roles, active: true },
      });
    } catch (error) {
      // Sin membresía la cuenta no sirve: se borra para no dejar un acceso suelto.
      await this.accounts!.deleteUser(created.id).catch(() => undefined);
      throw error;
    }
    await this.record(caller, 'USER_INVITED', { userId: created.username, email, roles, passwordTemporary: true });
    return {
      userId: membership.userId,
      name,
      email,
      roles: sortRoles(membership.roles),
      active: true,
      member: true,
      accountEnabled: true,
      createdAt: membership.createdAt.toISOString(),
      isSelf: false,
    };
  }

  /** Busca la cuenta de Keycloak de `userId` y comprueba que pertenezca a este tenant (por membresía o atributo). */
  private async accountFor(caller: Caller, userId: string, membership: TenantMembership | null): Promise<KeycloakAccount | null> {
    if (!this.accountsEnabled) return null;
    const account = await this.accounts!.findByUsername(userId);
    if (!account) return null;
    const tenants = account.attributes?.tenant ?? [];
    if (!membership && !tenants.includes(caller.tenantId)) throw new NotFoundException('Usuario no encontrado');
    return account;
  }

  /** Roles que conceden las OTRAS membresías activas de la persona (para no quitarlos del realm). */
  private async rolesElsewhere(userId: string, tenantId: string): Promise<Set<string>> {
    const rows = await runAsSystem('Usuarios: roles que otros tenants conceden a la misma cuenta', () =>
      this.prisma.tenantMembership.findMany({
        where: { userId: { equals: userId, mode: 'insensitive' }, active: true, NOT: { tenantId } },
        select: { roles: true },
      }),
    );
    return new Set(rows.flatMap((r) => r.roles));
  }

  /** Cambia los roles en este tenant. Si la cuenta no tenía membresía, se la crea (le da acceso). */
  async setRoles(caller: Caller, userId: string, rolesInput: unknown): Promise<PlatformUserView> {
    const roles = cleanRoles(rolesInput);
    const tenantId = await this.tenantUuid(caller);
    const membership = await this.prisma.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
    const account = await this.accountFor(caller, userId, membership);
    if (!membership && !account) throw new NotFoundException('Usuario no encontrado');
    if (this.isSelf(caller, userId) && !roles.includes('admin')) {
      throw new ForbiddenException('No puedes quitarte tu propio rol de administración');
    }
    const before = membership ? sortRoles(membership.roles) : [];
    if (!membership || !membership.active) await this.quotas?.assertCanAddMember(caller.tenantId, userId, true);

    if (account) {
      const current = await this.accounts!.realmRoles(account.id);
      const elsewhere = await this.rolesElsewhere(userId, tenantId);
      const add = roles.filter((r) => !current.includes(r));
      const remove = ASSIGNABLE_ROLES.filter((r) => current.includes(r) && !roles.includes(r) && !elsewhere.has(r));
      await this.accounts!.addRealmRoles(account.id, add);
      await this.accounts!.removeRealmRoles(account.id, remove);
      if (!account.enabled) await this.accounts!.enableUser(account.id);
    }
    const name = membership?.name ?? (account ? fullName(account) : null);
    const email = membership?.email ?? account?.email ?? null;
    const saved = await this.prisma.tenantMembership.upsert({
      where: { tenantId_userId: { tenantId, userId } },
      create: { tenantId, userId, name, email, roles, active: true },
      update: { roles, active: true },
    });
    await this.record(caller, membership ? 'USER_ROLES_CHANGED' : 'USER_ACCESS_GRANTED', { userId, before, after: roles });
    return {
      userId,
      name: saved.name,
      email: saved.email,
      roles: sortRoles(saved.roles),
      active: true,
      member: true,
      accountEnabled: account ? true : null,
      createdAt: saved.createdAt.toISOString(),
      isSelf: this.isSelf(caller, userId),
    };
  }

  /** Quita o devuelve el acceso a este tenant. La cuenta solo se deshabilita si ya no tiene otro tenant activo. */
  async setActive(caller: Caller, userId: string, active: boolean): Promise<{ userId: string; active: boolean }> {
    const tenantId = await this.tenantUuid(caller);
    const membership = await this.prisma.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
    if (!membership) throw new NotFoundException('Usuario no encontrado');
    if (!active && this.isSelf(caller, userId)) throw new ForbiddenException('No puedes desactivar tu propia cuenta');
    if (membership.active === active) return { userId, active };
    if (active) await this.quotas?.assertCanAddMember(caller.tenantId, userId, true);

    const account = await this.accountFor(caller, userId, membership);
    if (account) {
      if (active) {
        if (!account.enabled) await this.accounts!.enableUser(account.id);
      } else {
        const others = await runAsSystem('Usuarios: ¿la cuenta sigue activa en otro tenant?', () =>
          this.prisma.tenantMembership.count({
            where: { userId: { equals: userId, mode: 'insensitive' }, active: true, NOT: { tenantId } },
          }),
        );
        if (others === 0) await this.accounts!.disableUser(account.id);
      }
    }
    await this.prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId, userId } }, data: { active } });
    await this.record(caller, active ? 'USER_ENABLED' : 'USER_DISABLED', { userId });
    return { userId, active };
  }
}
