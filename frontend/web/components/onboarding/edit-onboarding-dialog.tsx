"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { OnboardingCaseView } from "@/libs/onboarding-flow";
import { apiClient } from "@/services/api-client";
import { buildOnboardingUpdatePayload } from "@/services/payloads";

export const ONBOARDING_KIND_TEXT: Record<string, string> = { EMPLEADO: "Empleado", PROVEEDOR: "Proveedor", CLIENTE: "Cliente" };

const CURP_RE = /^[A-Z][AEIOUX][A-Z]{2}\d{6}[HMX][A-Z]{5}[A-Z\d]\d$/;
const RFC_RE = /^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/;

type DeletableRow = Pick<OnboardingCaseView, "status" | "enabledSignerId" | "enabledDeleteAllowed">;
const wasEnabled = (row: DeletableRow) => row.status === "HABILITADO" || Boolean(row.enabledSignerId);

/**
 * ¿Se puede eliminar? Una identidad que llegó a estar habilitada respalda evidencia de firma y se conserva,
 * salvo que el servidor esté en modo de prueba y quien la elimina sea admin.
 */
export const canDeleteOnboarding = (row: DeletableRow, roles: readonly string[]) =>
  !wasEnabled(row) || (Boolean(row.enabledDeleteAllowed) && roles.includes("admin"));

/** Corregir tipo, nombre, correo, CURP o RFC de un alta abierta. El usuario de acceso no cambia. */
export function EditOnboardingDialog({
  row,
  open,
  onOpenChange,
}: {
  row: OnboardingCaseView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    kind: row.kind,
    fullName: row.fullName,
    email: row.email,
    curp: row.curp ?? "",
    rfc: row.rfc ?? "",
  });
  const payload = buildOnboardingUpdatePayload(row, form);
  const changed = Object.keys(payload).length > 0;
  const curp = form.curp.trim().toUpperCase();
  const rfc = form.rfc.trim().toUpperCase();
  const errors = {
    fullName: form.fullName.trim().length < 2 ? "Escribe el nombre completo." : undefined,
    email: /.+@.+\..+/.test(form.email.trim()) ? undefined : "Escribe un correo válido.",
    curp: curp && !CURP_RE.test(curp) ? "La CURP tiene 18 caracteres (4 letras, 6 dígitos, H/M, 5 letras y 2 más)." : undefined,
    rfc: rfc && !RFC_RE.test(rfc) ? "El RFC tiene 12 caracteres (persona moral) o 13 (persona física)." : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);
  const resetsIne = row.ineVerified && ("fullName" in payload || "curp" in payload);

  const save = useMutation({
    mutationFn: () => apiClient.patch<OnboardingCaseView>(`/onboarding/${row.id}`, payload),
    onSuccess: (updated) => {
      queryClient.setQueryData(["onboarding", row.id], updated);
      queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      queryClient.invalidateQueries({ queryKey: ["onboarding-audit", row.id] });
      toast.success(resetsIne ? "Datos corregidos. La INE debe verificarse otra vez." : "Datos corregidos.");
      onOpenChange(false);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "No se pudieron guardar los cambios"),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Editar datos del alta</DialogTitle>
          <DialogDescription>
            {row.username ? (
              <>
                El usuario de acceso <span className="font-mono">{row.username}</span> no cambia.
              </>
            ) : (
              "Corrige lo que se capturó mal. El cambio queda en la auditoría."
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && changed && !save.isPending) save.mutate();
          }}
        >
          <Field label="Tipo de persona" htmlFor="editar-tipo">
            <Select id="editar-tipo" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              {Object.entries(ONBOARDING_KIND_TEXT).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Nombre completo" htmlFor="editar-nombre" error={errors.fullName}>
            <Input id="editar-nombre" value={form.fullName} maxLength={160} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
          </Field>
          <Field label="Correo" htmlFor="editar-correo" error={errors.email}>
            <Input id="editar-correo" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="CURP" htmlFor="editar-curp" optional error={errors.curp}>
              <Input id="editar-curp" value={form.curp} maxLength={18} className="font-mono uppercase" onChange={(e) => setForm({ ...form, curp: e.target.value })} />
            </Field>
            <Field label="RFC" htmlFor="editar-rfc" optional error={errors.rfc}>
              <Input id="editar-rfc" value={form.rfc} maxLength={13} className="font-mono uppercase" onChange={(e) => setForm({ ...form, rfc: e.target.value })} />
            </Field>
          </div>
          {resetsIne ? (
            <p role="status" className="rounded-[14px] border border-border bg-muted/50 p-3 text-sm">
              La INE ya estaba verificada. Si cambias el nombre o la CURP, RH tendrá que verificarla otra vez antes de habilitar.
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!valid || !changed || save.isPending}>
              {save.isPending ? "Guardando…" : "Guardar cambios"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Confirmación para eliminar un alta con su INE, su selfie y su cuenta. */
export function DeleteOnboardingDialog({
  row,
  open,
  onOpenChange,
  onDeleted,
}: {
  row: OnboardingCaseView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => apiClient.delete<void>(`/onboarding/${row.id}`),
    onSuccess: () => {
      queryClient.setQueryData<OnboardingCaseView[]>(["onboarding"], (list) => list?.filter((x) => x.id !== row.id));
      queryClient.removeQueries({ queryKey: ["onboarding", row.id] });
      queryClient.invalidateQueries({ queryKey: ["onboarding"], exact: true });
      toast.success(`Alta de ${row.fullName} eliminada.`);
      onOpenChange(false);
      onDeleted?.();
    },
    onError: (e) => {
      onOpenChange(false);
      toast.error(e instanceof Error ? e.message : "No se pudo eliminar el alta");
    },
  });
  const pieces = [
    row.hasIneFront || row.hasIneBack ? "su INE" : null,
    row.hasSelfie ? "su prueba de vida" : null,
    row.username ? `su usuario ${row.username}` : null,
  ].filter(Boolean) as string[];
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => !remove.isPending && onOpenChange(o)}
      title={`¿Eliminar el alta de ${row.fullName}?`}
      description={`Se borran sus datos${pieces.length ? `, ${pieces.join(", ")}` : ""}.${wasEnabled(row) ? " Pierde el acceso; los documentos que haya firmado se conservan." : ""} No se puede deshacer. La auditoría conserva que existió y quién la eliminó.`}
      confirmLabel="Eliminar alta"
      destructive
      pending={remove.isPending}
      onConfirm={() => remove.mutate()}
    />
  );
}
