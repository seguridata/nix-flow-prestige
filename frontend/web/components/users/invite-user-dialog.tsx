"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy } from "lucide-react";
import { toast } from "sonner";

import { RolePicker } from "@/components/users/role-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { DEFAULT_INVITE_ROLES, type PlatformRole, type PlatformUser, type PlatformUsersResponse } from "@/libs/platform-users";
import { apiClient } from "@/services/api-client";

/** Invitar a alguien a la plataforma: crea su cuenta con contraseña temporal y le da los roles elegidos. */
export function InviteUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ fullName: "", email: "" });
  const [roles, setRoles] = useState<PlatformRole[]>(DEFAULT_INVITE_ROLES);
  const [touched, setTouched] = useState(false);
  const [created, setCreated] = useState<PlatformUser | null>(null);

  const errors = {
    fullName: form.fullName.trim().length < 2 ? "Escribe el nombre completo." : undefined,
    email: /.+@.+\..+/.test(form.email.trim()) ? undefined : "Escribe un correo válido.",
    roles: roles.length === 0 ? "Elige al menos un rol." : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);

  const invite = useMutation({
    mutationFn: () => apiClient.post<PlatformUser>("/users", { fullName: form.fullName.trim(), email: form.email.trim(), roles }),
    onSuccess: (user) => {
      queryClient.setQueryData<PlatformUsersResponse>(["platform-users"], (data) => (data ? { ...data, users: [...data.users, user] } : data));
      queryClient.invalidateQueries({ queryKey: ["platform-users"] });
      setCreated(user);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "No se pudo invitar"),
  });

  const close = (o: boolean) => {
    if (invite.isPending) return;
    onOpenChange(o);
    if (!o) {
      setForm({ fullName: "", email: "" });
      setRoles(DEFAULT_INVITE_ROLES);
      setTouched(false);
      setCreated(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92dvh] max-w-xl overflow-y-auto">
        {created ? (
          <div className="space-y-5">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="size-5 text-brand-green-ink" aria-hidden /> {created.name} ya tiene cuenta
              </DialogTitle>
              <DialogDescription>
                Entra con este usuario y la contraseña inicial de tu servidor. Prestige le pide cambiarla la primera vez.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-foreground p-4 text-background">
              <span className="min-w-0">
                <span className="block text-[12px] uppercase tracking-[0.14em] text-background/60">Usuario</span>
                <span className="block truncate font-mono text-lg">{created.userId}</span>
              </span>
              <Button
                variant="outline"
                size="sm"
                className="border-transparent bg-background text-foreground hover:bg-background/90"
                onClick={() => {
                  void navigator.clipboard?.writeText(created.userId);
                  toast.success("Usuario copiado.");
                }}
              >
                <Copy /> Copiar
              </Button>
            </div>
            <div className="flex justify-end">
              <Button onClick={() => close(false)}>Listo</Button>
            </div>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Invitar a una persona</DialogTitle>
              <DialogDescription>
                Se crea su cuenta para entrar a Prestige con los roles que elijas. Para que firme con identidad verificada, dale de alta
                también en Altas de identidad.
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                setTouched(true);
                if (valid && !invite.isPending) invite.mutate();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nombre completo" htmlFor="invitar-nombre" error={touched ? errors.fullName : undefined}>
                  <Input
                    id="invitar-nombre"
                    autoFocus
                    autoComplete="off"
                    value={form.fullName}
                    maxLength={160}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                  />
                </Field>
                <Field label="Correo" htmlFor="invitar-correo" error={touched ? errors.email : undefined}>
                  <Input
                    id="invitar-correo"
                    type="email"
                    autoComplete="off"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                  />
                </Field>
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Qué puede hacer</p>
                <RolePicker idPrefix="invitar-rol" value={roles} onChange={setRoles} disabled={invite.isPending} />
                {touched && errors.roles ? (
                  <p role="alert" className="text-sm text-destructive">
                    {errors.roles}
                  </p>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" disabled={invite.isPending} onClick={() => close(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={invite.isPending}>
                  {invite.isPending ? "Creando cuenta…" : "Crear cuenta"}
                </Button>
              </div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
