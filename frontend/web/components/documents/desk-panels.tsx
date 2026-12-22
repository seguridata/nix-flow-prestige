"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, PenTool, X } from "lucide-react";
import { motion } from "motion/react";
import { toast } from "sonner";

import { Accordion, ControlInput, ControlSelect, PersonDot } from "@/components/new/ficha";
import { signerName, signerState } from "@/libs/document-desk";
import { auditLabel } from "@/libs/envelope-status";
import { EASE_OUT } from "@/libs/motion";
import type { SignatureRequest, Signer } from "@/libs/types";
import { cn } from "@/libs/utils";
import { fetchColleagues } from "@/services/directory-service";
import { buildDelegatePayload } from "@/services/payloads";
import { delegateRequest } from "@/services/signature-requests-service";
import { useSession } from "@/store/session-store";

const when = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Botón secundario de la mesa: píldora gris con icono. */
export const softButton =
  "inline-flex h-11 items-center gap-2 rounded-full bg-foreground/[0.07] px-[18px] text-sm font-semibold outline-none transition-[background-color,transform] duration-200 hover:bg-foreground/[0.12] focus-visible:ring-2 focus-visible:ring-brand-green-ink active:scale-[0.98] disabled:opacity-50 [&_svg]:size-4";

export function SignersPanel({
  request,
  documentId,
  me,
  onCancel,
  cancelling,
}: {
  request: SignatureRequest | undefined;
  documentId: string;
  me: Signer | undefined;
  onCancel: () => void;
  cancelling: boolean;
}) {
  if (!request) {
    return (
      <>
        <PanelTitle>Quién firma</PanelTitle>
        <p className="mt-2 text-[15px] text-muted-foreground">Todavía no hay una solicitud de firma para este documento.</p>
      </>
    );
  }
  const open = request.status === "PENDIENTE" || request.status === "EN_FIRMA";
  const signed = request.signers.filter((s) => s.status === "FIRMADO").length;
  return (
    <>
      <PanelTitle>Quién firma</PanelTitle>
      <p className="mb-3 mt-1 text-sm text-muted-foreground">
        {signed} de {request.signers.length} {request.signers.length === 1 ? "firma" : "firmas"}. {request.order === "SECUENCIAL" ? "Firman uno tras otro." : "Pueden firmar en cualquier orden."}
      </p>
      <ol>
        {request.signers.map((s, i) => {
          const state = signerState(request, i);
          const verb = s.role === "REVISOR" ? "Revisó" : "Firmó";
          const mine = s === me;
          const text = {
            done: `${verb}${s.signedAt ? ` el ${when.format(new Date(s.signedAt))}` : ""}`,
            rejected: "Rechazó el documento",
            now: mine ? "Es tu turno" : s.role === "REVISOR" ? "Le toca revisar" : "Le toca firmar",
            later: "Le llega cuando terminen los anteriores",
            closed: "No llegó a firmar",
          }[state];
          return (
            <motion.li
              key={s.signerId}
              className="flex items-center gap-3.5 border-t border-[#e3e6e0] py-3.5 first:border-t-0"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.05 + Math.min(i, 8) * 0.05, ease: EASE_OUT }}
            >
              <PersonDot index={i} name={signerName(s)} className="size-11 text-sm" />
              <div className="min-w-0 flex-1">
                <p className="break-words text-[15px] font-semibold leading-snug">
                  {signerName(s)}
                  {mine && !s.delegatedTo ? <span className="font-normal text-muted-foreground"> (tú)</span> : null}
                </p>
                <p className={cn("text-[13px] leading-snug text-muted-foreground", state === "now" && "font-semibold text-brand-green-ink")}>{text}</p>
                {s.delegatedTo ? (
                  <p className="text-[13px] leading-snug text-muted-foreground">Firma en su lugar {mine ? "tú" : (s.delegatedToName ?? s.delegatedTo)}</p>
                ) : null}
              </div>
              {state === "done" ? <Check className="size-5 shrink-0 text-brand-green-ink" strokeWidth={2.4} aria-hidden /> : state === "rejected" ? <X className="size-5 shrink-0 text-destructive" strokeWidth={2.4} aria-hidden /> : null}
            </motion.li>
          );
        })}
      </ol>
      {me?.status === "PENDIENTE" && open ? (
        <Accordion title="¿No puedes firmar?" summary="Pásalo a otra persona">
          <Delegate requestId={request.id} documentId={documentId} />
        </Accordion>
      ) : null}
      {open ? (
        <div className="flex flex-wrap gap-2 border-t border-[#e3e6e0] pt-5">
          <Link href={`/documents/${documentId}/fields`} className={softButton}>
            <PenTool strokeWidth={1.75} aria-hidden /> Colocar campos
          </Link>
          <button type="button" className={softButton} onClick={onCancel} disabled={cancelling}>
            <X strokeWidth={1.75} aria-hidden /> Cancelar solicitud
          </button>
        </div>
      ) : null}
    </>
  );
}

/** Delegar eligiendo a una persona del directorio; si el directorio no carga, se escribe su correo. */
function Delegate({ requestId, documentId }: { requestId: string; documentId: string }) {
  const { signerId } = useSession();
  const queryClient = useQueryClient();
  const [to, setTo] = useState("");
  const colleagues = useQuery({ queryKey: ["colleagues"], queryFn: fetchColleagues });
  const people = (colleagues.data ?? []).filter((c) => c.userId !== signerId);
  const delegate = useMutation({
    mutationFn: () => delegateRequest(requestId, buildDelegatePayload(to, people.find((c) => c.userId === to)?.name ?? "")),
    onSuccess: () => {
      toast.success("Firma delegada.");
      setTo("");
      queryClient.invalidateQueries({ queryKey: ["signature-requests", "document", documentId] });
      queryClient.invalidateQueries({ queryKey: ["inbox", signerId] });
      queryClient.invalidateQueries({ queryKey: ["audit", requestId] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "No se pudo delegar la firma."),
  });

  return (
    <form
      className="pb-6 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (to.trim() && !delegate.isPending) delegate.mutate();
      }}
    >
      {people.length > 0 ? (
        <ControlSelect aria-label="Suplente" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Elige a tu suplente</option>
          {people.map((c) => (
            <option key={c.userId} value={c.userId}>
              {c.name ?? c.email ?? c.userId}
            </option>
          ))}
        </ControlSelect>
      ) : (
        <ControlInput aria-label="Correo de tu suplente" placeholder={colleagues.isLoading ? "Cargando personas…" : "Correo de tu suplente"} disabled={colleagues.isLoading} value={to} onChange={(e) => setTo(e.target.value)} />
      )}
      <p className="mt-2.5 text-[13px] leading-snug text-muted-foreground">Tu suplente firma en tu lugar y queda registrado que tú delegaste.</p>
      <button type="submit" disabled={!to.trim() || delegate.isPending} className={cn(softButton, "mt-4")}>
        {delegate.isPending ? "Delegando…" : "Delegar mi firma"}
      </button>
    </form>
  );
}

export interface AuditEvent {
  action: string;
  actorId: string;
  createdAt: string;
}

/** Lo que ha pasado con el documento, lo más reciente primero. */
export function HistoryPanel({ events, loading, failed, signers }: { events: AuditEvent[]; loading: boolean; failed: boolean; signers: Signer[] }) {
  const names = new Map(signers.flatMap((s) => [[s.signerId, signerName(s)] as const, ...(s.delegatedTo ? [[s.delegatedTo, s.delegatedToName ?? s.delegatedTo] as const] : [])]));
  const rows = [...events].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <>
      <PanelTitle>Historia</PanelTitle>
      {rows.length === 0 ? (
        <p className="mt-2 text-[15px] text-muted-foreground">{loading ? "Cargando la historia…" : failed ? "No pudimos cargar la historia." : "Todavía no hay movimientos."}</p>
      ) : (
        <ol className="mt-3 max-h-[58vh] overflow-y-auto pr-1">
          {rows.map((e, i) => (
            <motion.li
              key={`${e.action}-${e.createdAt}-${i}`}
              className="grid grid-cols-[9px_minmax(0,1fr)] gap-x-4 py-2.5"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.36, delay: Math.min(i, 8) * 0.04, ease: EASE_OUT }}
            >
              <span aria-hidden className="mt-[7px] size-[9px] rounded-full bg-primary" />
              <div className="min-w-0">
                <p className="text-[15px] leading-snug">{auditLabel(e.action)}</p>
                <p className="text-[13px] text-muted-foreground">
                  {names.has(e.actorId) ? `${names.get(e.actorId)}, ` : ""}
                  {when.format(new Date(e.createdAt))}
                </p>
              </div>
            </motion.li>
          ))}
        </ol>
      )}
    </>
  );
}

export function PanelTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-[22px] font-semibold leading-tight tracking-[-0.02em]">{children}</h2>;
}
