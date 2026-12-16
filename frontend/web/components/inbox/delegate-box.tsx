"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { buildDelegatePayload } from "@/services/payloads";
import { delegateRequest } from "@/services/signature-requests-service";

/** Delegar mi firma de un sobre en otra persona. Tras delegar, el sobre deja de pedirme acción. */
export function DelegateBox({ signatureRequestId, onDone }: { signatureRequestId: string; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [toName, setToName] = useState("");
  const delegate = useMutation({
    mutationFn: () => delegateRequest(signatureRequestId, buildDelegatePayload(to, toName)),
    onSuccess: () => {
      toast.success("Firma delegada.");
      setTo("");
      setToName("");
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <details className="group rounded-xl border border-white/15 bg-white/5">
      <summary className="flex min-h-11 cursor-pointer list-none items-center px-4 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        Delegar esta firma
        <span className="ml-auto text-white/70 group-open:hidden">Abrir</span>
      </summary>
      <form
        className="space-y-4 rounded-b-xl bg-background px-4 py-4 text-foreground"
        onSubmit={(e) => {
          e.preventDefault();
          if (!to.trim()) return toast.error("Indica a quién delegar.");
          delegate.mutate();
        }}
      >
        <Field label="Usuario destino" htmlFor={`del-${signatureRequestId}`} hint="Quien recibirá la firma en tu lugar.">
          <Input id={`del-${signatureRequestId}`} value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Nombre" htmlFor={`del-name-${signatureRequestId}`} optional>
          <Input id={`del-name-${signatureRequestId}`} value={toName} onChange={(e) => setToName(e.target.value)} />
        </Field>
        <Button type="submit" disabled={delegate.isPending}>
          {delegate.isPending ? "Delegando…" : "Delegar firma"}
        </Button>
      </form>
    </details>
  );
}
