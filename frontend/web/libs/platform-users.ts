/** Usuarios de la plataforma (Configuración → Usuarios). Lo puro vive aquí para probarlo sin React. */

export type PlatformRole = "signer" | "sender" | "rh" | "auditor" | "admin";

export interface PlatformUser {
  userId: string;
  name: string | null;
  email: string | null;
  roles: string[];
  active: boolean;
  /** `false`: la cuenta existe para este espacio pero no tiene acceso (p. ej. creada por un alta). */
  member: boolean;
  accountEnabled: boolean | null;
  createdAt: string | null;
  isSelf: boolean;
}

export interface PlatformUsersResponse {
  accountsEnabled: boolean;
  roles: PlatformRole[];
  users: PlatformUser[];
}

export const ROLE_TEXT: Record<PlatformRole, { label: string; detail: string }> = {
  signer: { label: "Firma", detail: "Firma y revisa los documentos que le envían." },
  sender: { label: "Envía", detail: "Crea expedientes y manda documentos a firma." },
  rh: { label: "RH", detail: "Da de alta identidades: INE, prueba de vida y habilitación." },
  auditor: { label: "Auditoría", detail: "Solo lectura de expedientes, evidencia y bitácora." },
  admin: { label: "Administración", detail: "Procesos, políticas, marca y usuarios de la empresa." },
};

export const ROLE_ORDER: PlatformRole[] = ["signer", "sender", "rh", "auditor", "admin"];

/** Roles con los que empieza una invitación: lo que necesita casi cualquiera para trabajar. */
export const DEFAULT_INVITE_ROLES: PlatformRole[] = ["signer", "sender"];

export const roleLabel = (role: string) => ROLE_TEXT[role as PlatformRole]?.label ?? role;

export type UserState = "active" | "disabled" | "no-access";

export function userState(u: Pick<PlatformUser, "member" | "active">): UserState {
  if (!u.member) return "no-access";
  return u.active ? "active" : "disabled";
}

export const STATE_TEXT: Record<UserState, { label: string; tone: "good" | "neutral" | "bad" }> = {
  active: { label: "Con acceso", tone: "good" },
  disabled: { label: "Desactivado", tone: "neutral" },
  "no-access": { label: "Sin acceso", tone: "bad" },
};

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Filtra por texto (nombre, usuario o correo) y, si se da, por rol. Los activos primero, luego por nombre. */
export function filterUsers(users: PlatformUser[], query: string, role: PlatformRole | null): PlatformUser[] {
  const q = norm(query.trim());
  const rank: Record<UserState, number> = { "no-access": 0, active: 1, disabled: 2 };
  return users
    .filter((u) => !role || u.roles.includes(role))
    .filter((u) => !q || norm(`${u.name ?? ""} ${u.userId} ${u.email ?? ""}`).includes(q))
    .sort((a, b) => rank[userState(a)] - rank[userState(b)] || (a.name ?? a.userId).localeCompare(b.name ?? b.userId, "es"));
}

/** Cuántas personas con acceso tiene cada rol. */
export function countByRole(users: PlatformUser[]): Record<PlatformRole, number> {
  const out = Object.fromEntries(ROLE_ORDER.map((r) => [r, 0])) as Record<PlatformRole, number>;
  for (const u of users) {
    if (userState(u) !== "active") continue;
    for (const r of u.roles) if (r in out) out[r as PlatformRole] += 1;
  }
  return out;
}

export function initialsOf(u: Pick<PlatformUser, "name" | "userId">): string {
  const words = (u.name ?? u.userId).trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? "") : "";
  return (first + last).toUpperCase() || "·";
}

/** ¿Se puede guardar este cambio de roles? Al menos uno, distinto de lo actual y sin quitarse admin a uno mismo. */
export function rolesChangeProblem(user: PlatformUser, next: PlatformRole[]): string | null {
  if (next.length === 0) return "Elige al menos un rol.";
  if (user.isSelf && !next.includes("admin")) return "No puedes quitarte tu propio rol de administración.";
  return null;
}

export const sameRoles = (a: string[], b: string[]) => a.length === b.length && a.every((r) => b.includes(r));
