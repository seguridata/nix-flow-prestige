"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { clearOutOfOffice, fetchOutOfOffice, setOutOfOffice } from "@/services/availability-service";

/** Fuera de oficina: delega en un suplente cada nueva solicitud de firma dirigida a mí. */
export function OutOfOfficeCard() {
  const queryClient = useQueryClient();
  const ooo = useQuery({ queryKey: ["out-of-office"], queryFn: fetchOutOfOffice });
  const [delegateId, setDelegateId] = useState("");
  const [delegateName, setDelegateName] = useState("");
  const [reason, setReason] = useState("");

  const save = useMutation({
    mutationFn: () =>
      setOutOfOffice({
        delegateId: delegateId.trim(),
        delegateName: delegateName.trim() || undefined,
        reason: reason.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success("Fuera de oficina activado. Las nuevas firmas se delegarán.");
      queryClient.invalidateQueries({ queryKey: ["out-of-office"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const clear = useMutation({
    mutationFn: clearOutOfOffice,
    onSuccess: () => {
      toast.success("Fuera de oficina desactivado.");
      queryClient.invalidateQueries({ queryKey: ["out-of-office"] });
    },
  });

  const active = ooo.data ?? null;

  return (
    <details className="group mt-8 rounded-xl border border-border/80 bg-background shadow-card" open={active ? true : undefined}>
      <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="font-medium">Fuera de oficina</span>
        {active ? (
          <Badge variant="pending">Activo · suplente: {active.delegateName ?? active.delegateId}</Badge>
        ) : (
          <span className="text-sm text-muted-foreground">Desactivado</span>
        )}
        <span className="ml-auto text-sm text-muted-foreground group-open:hidden">Configurar</span>
      </summary>
      <div className="border-t border-border px-4 py-4">
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          Mientras esté activo, cada nueva solicitud de firma dirigida a ti se delega automáticamente en tu suplente. Queda
          registrado en la auditoría.
        </p>

        {active ? (
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
            <span>Suplente: {active.delegateName ?? active.delegateId}</span>
            {active.reason ? <span className="text-muted-foreground">· {active.reason}</span> : null}
            <Button variant="outline" className="sm:ml-auto" onClick={() => clear.mutate()} disabled={clear.isPending}>
              Desactivar fuera de oficina
            </Button>
          </div>
        ) : (
          <form
            className="mt-4 grid gap-4 sm:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!delegateId.trim()) return toast.error("Indica el usuario suplente.");
              save.mutate();
            }}
          >
            <Field label="Usuario suplente" htmlFor="ooo-id" hint="Su identificador de usuario.">
              <Input id="ooo-id" value={delegateId} onChange={(e) => setDelegateId(e.target.value)} />
            </Field>
            <Field label="Nombre del suplente" htmlFor="ooo-name" optional>
              <Input id="ooo-name" value={delegateName} onChange={(e) => setDelegateName(e.target.value)} />
            </Field>
            <Field label="Motivo" htmlFor="ooo-reason" optional>
              <Input id="ooo-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <div className="sm:col-span-3">
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Activando…" : "Activar fuera de oficina"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </details>
  );
}
