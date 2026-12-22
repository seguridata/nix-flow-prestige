"use client";

import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

import { resendInvite } from "@/services/signature-requests-service";

/** Manda otra vez su correo, con un enlace nuevo, a quien todavía no firma. */
export function ResendLink({ requestId, signerId, name }: { requestId: string; signerId: string; name: string }) {
  const resend = useMutation({
    mutationFn: () => resendInvite(requestId, signerId),
    onSuccess: (r) => toast.success(`Enlace nuevo en camino a ${r.sentTo}.`),
    onError: (e) => toast.error(e instanceof Error ? e.message : "No se pudo reenviar el enlace."),
  });
  return (
    <button
      type="button"
      aria-label={`Reenviar enlace a ${name}`}
      disabled={resend.isPending || resend.isSuccess}
      onClick={() => resend.mutate()}
      className="ml-auto min-h-9 shrink-0 self-start rounded text-[13px] font-medium underline decoration-primary decoration-2 underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground disabled:no-underline"
    >
      {resend.isPending ? "Reenviando…" : resend.isSuccess ? "Reenviado" : "Reenviar enlace"}
    </button>
  );
}
