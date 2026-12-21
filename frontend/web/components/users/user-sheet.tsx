"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, KeyRound, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";

import { RolePicker } from "@/components/users/role-picker";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tag } from "@/components/ui/pill-cta";
import { Sheet, SheetClose, SheetContent } from "@/components/ui/sheet";
import {
  ROLE_ORDER,
  STATE_TEXT,
  initialsOf,
  rolesChangeProblem,
  sameRoles,
  userState,
  type PlatformRole,
  type PlatformUser,
} from "@/libs/platform-users";
import { apiClient } from "@/services/api-client";

const since = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric" });

/** Detalle de una persona: sus roles en este espacio y su acceso. Cada cambio queda en la auditoría. */
export function UserSheet({ user, onClose }: { user: PlatformUser; onClose: () => void }) {
  const queryClient = useQueryClient();
  const state = userState(user);
  const [roles, setRoles] = useState<PlatformRole[]>(ROLE_ORDER.filter((r) => user.roles.includes(r)));
  const [confirmDisable, setConfirmDisable] = useState(false);
  const problem = rolesChangeProblem(user, roles);
  const changed = !sameRoles(roles, user.roles);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["platform-users"] });
  const path = `/users/${encodeURIComponent(user.userId)}`;

  const save = useMutation({
    mutationFn: () => apiClient.put<PlatformUser>(`${path}/roles`, { roles }),
    onSuccess: () => {
      toast.success(state === "no-access" ? `${user.name ?? user.userId} ya puede entrar.` : "Roles actualizados.");
      refresh();
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "No se pudieron guardar los roles"),
  });
  const setActive = useMutation({
    mutationFn: (active: boolean) => apiClient.post(`${path}/${active ? "enable" : "disable"}`, {}),
    onSuccess: (_d, active) => {
      toast.success(active ? "Acceso devuelto." : "Acceso quitado. Lo que hizo sigue en la auditoría.");
      setConfirmDisable(false);
      refresh();
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "No se pudo cambiar el acceso"),
  });
  const busy = save.isPending || setActive.isPending;

  return (
    <Sheet open onOpenChange={(o) => !o && !busy && onClose()}>
      <SheetContent title={`Usuario ${user.name ?? user.userId}`} className="data-[vaul-drawer-direction=right]:w-[min(520px,100vw)]">
        <div className="flex h-full flex-col">
          <header className="flex items-start gap-4 border-b border-border/70 p-6">
            <span className="grid size-14 shrink-0 place-items-center rounded-full bg-foreground text-lg font-medium text-background" aria-hidden>
              {initialsOf(user)}
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-2xl font-medium tracking-[-0.02em]">{user.name ?? user.userId}</h2>
              <p className="mt-1 truncate text-sm text-muted-foreground">{user.email ?? "Sin correo"}</p>
              <p className="mt-2.5 flex flex-wrap items-center gap-2 text-sm">
                <Tag tone={STATE_TEXT[state].tone}>{STATE_TEXT[state].label}</Tag>
                <span className="font-mono text-xs text-muted-foreground" title="Usuario para entrar a Prestige">
                  {user.userId}
                </span>
                {user.isSelf ? <Tag tone="dark">Tú</Tag> : null}
              </p>
            </div>
            <SheetClose
              aria-label="Cerrar"
              className="-mr-2 -mt-2 grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" aria-hidden />
            </SheetClose>
          </header>

          <div className="flex-1 space-y-6 overflow-y-auto p-6">
            {state === "no-access" ? (
              <p className="rounded-2xl bg-[#fbe9e3] p-4 text-sm text-[#7a2c17]">
                Esta cuenta se creó para tu empresa, pero todavía no puede entrar. Elige sus roles y dale acceso.
              </p>
            ) : null}
            {state === "disabled" ? (
              <p className="rounded-2xl bg-foreground/[0.05] p-4 text-sm text-muted-foreground">
                No puede entrar a Prestige. Sus firmas y su historial se conservan.
              </p>
            ) : null}
            <section aria-labelledby="roles-title" className="space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <h3 id="roles-title" className="text-base font-semibold">
                  Qué puede hacer
                </h3>
                {user.accountEnabled === null && state !== "no-access" ? (
                  <span className="text-xs text-muted-foreground">Sin cuenta en el servidor de acceso</span>
                ) : null}
              </div>
              <RolePicker
                idPrefix={`roles-${user.userId}`}
                value={roles}
                onChange={setRoles}
                disabled={busy || state === "disabled"}
                locked={user.isSelf ? ["admin"] : []}
                lockedHint="Tu propio rol de administración no se quita desde aquí."
              />
              {changed && problem ? (
                <p role="alert" className="text-sm text-destructive">
                  {problem}
                </p>
              ) : null}
            </section>
            {user.createdAt ? <p className="text-sm text-muted-foreground">En Prestige desde el {since.format(new Date(user.createdAt))}.</p> : null}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 p-6">
            {state === "active" && !user.isSelf ? (
              <Button variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => setConfirmDisable(true)}>
                <Ban /> Quitar acceso
              </Button>
            ) : state === "disabled" ? (
              <Button variant="outline" disabled={busy} onClick={() => setActive.mutate(true)}>
                <RotateCcw /> {setActive.isPending ? "Devolviendo…" : "Devolver acceso"}
              </Button>
            ) : (
              <span />
            )}
            {state !== "disabled" ? (
              <Button disabled={busy || Boolean(problem) || (state !== "no-access" && !changed)} onClick={() => save.mutate()}>
                {state === "no-access" ? <KeyRound /> : null}
                {save.isPending ? "Guardando…" : state === "no-access" ? "Dar acceso" : "Guardar roles"}
              </Button>
            ) : null}
          </footer>
        </div>
        <ConfirmDialog
          open={confirmDisable}
          onOpenChange={setConfirmDisable}
          title={`¿Quitar el acceso a ${user.name ?? user.userId}?`}
          description="Ya no podrá entrar a Prestige en tu empresa. Lo que firmó y envió sigue válido y en la auditoría. Puedes devolverle el acceso después."
          confirmLabel="Quitar acceso"
          destructive
          pending={setActive.isPending}
          onConfirm={() => setActive.mutate(false)}
        />
      </SheetContent>
    </Sheet>
  );
}
