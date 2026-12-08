import { runAsSystem } from '../prisma/tenant-guard';

/** Lo mínimo del cliente de Prisma que hace falta para resolver membresías (facilita las pruebas). */
export interface MembershipReader {
  tenantMembership: {
    findMany(args: {
      where: { userId: { in: string[] }; active: true };
      include: { tenant: true };
    }): Promise<MembershipRow[]>;
  };
}

export interface MembershipRow {
  tenantId: string;
  roles?: string[];
  tenant: { id: string; slug: string; active: boolean };
}

export interface ResolvedTenant {
  /** Slug del tenant: el valor que guardan casi todas las tablas en `tenantId`. */
  slug: string;
  /** UUID del `Tenant`: lo guardan `TenantMembership` y `Policy`. */
  id: string;
  /** Roles que el token trae Y que la membresía concede en ESTE tenant. */
  roles: string[];
}

/**
 * Busca la membresía activa del usuario en el tenant pedido (slug o UUID) y devuelve el tenant con los roles
 * efectivos. Los roles del realm de Keycloak son globales; aquí se recortan a los de la membresía para que ser
 * `admin` en un tenant no haga `admin` en otro. Devuelve `null` si el usuario no tiene membresías; `undefined` si
 * tiene alguna pero no en ese tenant (o el tenant está inactivo).
 */
export async function resolveTenantMembership(
  prisma: MembershipReader,
  userIds: readonly string[],
  requested: string,
  tokenRoles: readonly string[],
): Promise<ResolvedTenant | null | undefined> {
  const ids = [...new Set(userIds.filter((v) => typeof v === 'string' && v.length > 0))];
  if (ids.length === 0) return null;
  // Búsqueda LEGÍTIMAMENTE entre tenants: aquí todavía no se sabe en qué tenant actúa el usuario; justo esto lo
  // determina («¿a qué tenants pertenece este userId?»). Acotada por `userId` y `active`.
  const memberships = await runAsSystem('resolver membresías del usuario', () =>
    prisma.tenantMembership.findMany({ where: { userId: { in: ids }, active: true }, include: { tenant: true } }),
  );
  if (memberships.length === 0) return null;
  const match = memberships.filter(
    (m) => m.tenant.active && (m.tenant.slug === requested || m.tenant.id === requested || m.tenantId === requested),
  );
  if (match.length === 0) return undefined;
  // El usuario puede tener dos filas (una por `preferred_username` y otra por `sub`): se unen sus roles.
  const granted = new Set(match.flatMap((m) => m.roles ?? []));
  return {
    slug: match[0].tenant.slug,
    id: match[0].tenant.id,
    roles: tokenRoles.filter((r) => granted.has(r)),
  };
}
