"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { ChevronRight, Search, UserPlus } from "lucide-react";

import { ConfigShell } from "@/components/layout/config-shell";
import { InviteUserDialog } from "@/components/users/invite-user-dialog";
import { UserSheet } from "@/components/users/user-sheet";
import { Tag } from "@/components/ui/pill-cta";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/libs/motion";
import {
  ROLE_ORDER,
  ROLE_TEXT,
  STATE_TEXT,
  countByRole,
  filterUsers,
  initialsOf,
  roleLabel,
  userState,
  type PlatformRole,
  type PlatformUsersResponse,
} from "@/libs/platform-users";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";

/**
 * Usuarios: quién entra a Prestige en tu empresa y qué puede hacer. Invitar crea la cuenta en el servidor de acceso
 * con contraseña temporal; los roles valen solo en esta empresa. Solo administración.
 */
export default function UsuariosPage() {
  const reduce = useReducedMotion();
  const query = useQuery({ queryKey: ["platform-users"], queryFn: () => apiClient.get<PlatformUsersResponse>("/users") });
  const [inviting, setInviting] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [role, setRole] = useState<PlatformRole | null>(null);

  const users = query.data?.users ?? [];
  const shown = filterUsers(users, text, role);
  const counts = countByRole(users);
  const withAccess = users.filter((u) => userState(u) === "active").length;
  const pending = users.filter((u) => userState(u) === "no-access").length;
  const open = users.find((u) => u.userId === openId) ?? null;
  const canInvite = query.data?.accountsEnabled ?? false;

  return (
    <ConfigShell
      title="Usuarios"
      description="Quién entra a Prestige en tu empresa y qué puede hacer. Cada cambio queda en la auditoría con tu nombre."
      actions={
        <button
          type="button"
          onClick={() => setInviting(true)}
          disabled={!canInvite}
          className="group inline-flex h-11 items-center gap-2.5 rounded-full bg-foreground pl-4 pr-1.5 text-sm font-medium text-background outline-none transition-[transform,opacity] duration-200 hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          <UserPlus className="size-4" aria-hidden />
          Invitar
          <span className="grid size-8 place-items-center rounded-full bg-primary text-foreground transition-transform duration-200 group-hover:translate-x-0.5">
            <ChevronRight className="size-4" aria-hidden />
          </span>
        </button>
      }
    >
      {query.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-16 rounded-2xl" />
          <Skeleton className="h-16 rounded-2xl" />
        </div>
      ) : query.isError ? (
        <p role="alert" className="text-sm text-destructive">
          No se pudieron cargar los usuarios: {(query.error as Error).message}
        </p>
      ) : (
        <div className="space-y-6">
          {!canInvite ? (
            <p className="rounded-2xl bg-foreground/[0.05] p-4 text-sm text-muted-foreground">
              Este servidor no tiene configurada la creación de cuentas, así que no se puede invitar desde aquí. Sí puedes cambiar
              roles y quitar o devolver el acceso de quien ya tiene membresía.
            </p>
          ) : null}

          <div role="group" aria-label="Filtrar por rol" className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            <RoleTile label="Todos" detail={`${withAccess} con acceso`} count={users.length} active={role === null} onClick={() => setRole(null)} />
            {ROLE_ORDER.map((r) => (
              <RoleTile
                key={r}
                label={ROLE_TEXT[r].label}
                detail={ROLE_TEXT[r].detail}
                count={counts[r]}
                active={role === r}
                onClick={() => setRole(role === r ? null : r)}
              />
            ))}
          </div>

          {pending > 0 ? (
            <p className="flex items-center gap-2.5 text-sm">
              <Tag tone="bad">{pending === 1 ? "1 sin acceso" : `${pending} sin acceso`}</Tag>
              <span className="text-muted-foreground">Cuentas de tu empresa que aún no pueden entrar. Ábrelas para darles acceso.</span>
            </p>
          ) : null}

          <label className="relative block">
            <span className="sr-only">Buscar usuario</span>
            <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Nombre, usuario o correo"
              className="h-12 w-full rounded-2xl bg-foreground/[0.05] pl-11 pr-4 text-sm outline-none transition-[background,box-shadow] duration-200 placeholder:text-muted-foreground focus:bg-background focus:shadow-[0_0_0_1.5px_var(--color-foreground)]"
            />
          </label>

          {shown.length === 0 ? (
            <p className="rounded-2xl bg-foreground/[0.03] px-5 py-10 text-center text-sm text-muted-foreground">
              {users.length === 0 ? "Todavía no hay usuarios. Invita a la primera persona." : "Nadie coincide con la búsqueda."}
            </p>
          ) : (
            <ul className="divide-y divide-border/70 overflow-hidden rounded-[22px] ring-1 ring-foreground/[0.07]" aria-label="Usuarios">
              {shown.map((u, i) => {
                const state = userState(u);
                return (
                  <motion.li
                    key={u.userId}
                    initial={reduce ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: Math.min(i, 12) * 0.03, ease: EASE_OUT }}
                  >
                    <button
                      type="button"
                      onClick={() => setOpenId(u.userId)}
                      className="group flex w-full items-center gap-4 px-4 py-3.5 text-left outline-none transition-colors duration-200 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "grid size-10 shrink-0 place-items-center rounded-full text-sm font-medium",
                          state === "active" ? "bg-foreground text-background" : "bg-foreground/[0.07] text-muted-foreground",
                        )}
                      >
                        {initialsOf(u)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className={cn("truncate text-[15px] font-medium", state === "disabled" && "text-muted-foreground")}>
                            {u.name ?? u.userId}
                          </span>
                          {u.isSelf ? <span className="text-xs text-muted-foreground">(tú)</span> : null}
                        </span>
                        <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[13px] text-muted-foreground">
                          <span className="font-mono text-xs">{u.userId}</span>
                          {u.email ? (
                            <>
                              <span aria-hidden>·</span>
                              <span className="truncate">{u.email}</span>
                            </>
                          ) : null}
                        </span>
                      </span>
                      <span className="hidden max-w-[40%] flex-wrap justify-end gap-1.5 md:flex">
                        {u.roles.map((r) => (
                          <span key={r} className="rounded-full bg-foreground/[0.06] px-2.5 py-1 text-xs font-medium text-foreground/80">
                            {roleLabel(r)}
                          </span>
                        ))}
                      </span>
                      {state !== "active" ? <Tag tone={STATE_TEXT[state].tone}>{STATE_TEXT[state].label}</Tag> : null}
                      <ChevronRight
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-hover:translate-x-0.5"
                      />
                    </button>
                  </motion.li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <InviteUserDialog open={inviting} onOpenChange={setInviting} />
      {open ? <UserSheet key={open.userId} user={open} onClose={() => setOpenId(null)} /> : null}
    </ConfigShell>
  );
}

function RoleTile({ label, detail, count, active, onClick }: { label: string; detail: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={detail}
      onClick={onClick}
      className={cn(
        "flex min-h-[84px] flex-col justify-between rounded-2xl p-3.5 text-left outline-none ring-1 transition-[background-color,color,transform] duration-200 hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ring",
        active ? "bg-foreground text-background ring-foreground" : "bg-foreground/[0.03] ring-foreground/[0.07] hover:bg-foreground/[0.06]",
      )}
    >
      <span className={cn("text-[13px] font-medium", active ? "text-background/70" : "text-muted-foreground")}>{label}</span>
      <span className="text-[28px] font-medium leading-none tracking-[-0.03em] tabular-nums">{count}</span>
    </button>
  );
}
