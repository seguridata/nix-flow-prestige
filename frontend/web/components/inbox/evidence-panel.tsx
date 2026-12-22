"use client";

import Link from "next/link";
import type { Route } from "next";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { Check, ChevronDown, Lock, ShieldAlert, ShieldCheck, X } from "lucide-react";

import { EASE_OUT } from "@/libs/motion";
import { DelegateBox } from "@/components/inbox/delegate-box";
import { ResendLink } from "@/components/inbox/resend-link";
import { DueLabel } from "@/components/inbox/due-label";
import { PillCta, Tag } from "@/components/ui/pill-cta";
import { auditLabel, isClosedStatus, shortHash, envelopeKind, signerLabel, statusSentence, type EnvelopeRow } from "@/libs/envelope-status";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { fetchDocument } from "@/services/documents-service";
import { fetchEvidenceForRequest, verifyEvidenceManifest } from "@/services/evidence-service";

interface AuditEvent {
  action: string;
  actorId: string;
  createdAt: string;
}

const time = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric" });

/**
 * El lector de la Bandeja: el sobre elegido, abierto sin salir de la lista. Quién ya firmó, a quién le toca y quién
 * sigue; la integridad (el sello de «Íntegro» sale del verificador del BFF, no de un candado decorativo); la acción
 * principal; y, plegada, la línea de evidencia.
 */
export function EvidencePanel({ row, onCancel, onDelegated }: { row: EnvelopeRow; onCancel?: () => void; onDelegated?: () => void }) {
  const doc = useQuery({ queryKey: ["document", row.documentId], queryFn: () => fetchDocument(row.documentId) });
  const audit = useQuery({
    queryKey: ["audit", row.signatureRequestId],
    queryFn: () => apiClient.get<AuditEvent[]>(`/process-audit?signatureRequestId=${encodeURIComponent(row.signatureRequestId)}`),
  });
  const closed = row.status === "COMPLETADA";
  const verification = useQuery({
    queryKey: ["evidence-verify", row.signatureRequestId],
    enabled: closed,
    queryFn: async () => {
      const manifest = await fetchEvidenceForRequest(row.signatureRequestId);
      // El servidor busca por `manifestId` (no por el UUID `id` de la fila).
      return manifest ? await verifyEvidenceManifest(manifest.manifestId) : null;
    },
  });

  const kind = envelopeKind(row);
  const signers = row.signers ?? [];
  const events = audit.data ?? [];
  const open = !isClosedStatus(row.status);

  return (
    <section aria-label="Sobre seleccionado" className="rounded-[1.6rem] bg-foreground/[0.04] p-1.5 shadow-[inset_0_0_0_1px_rgb(25_25_25/0.05)]">
      <div className="flex flex-col gap-6 rounded-[calc(1.6rem-0.375rem)] bg-background p-6 shadow-[0_1px_2px_rgb(25_25_25/0.04),0_14px_30px_-24px_rgb(25_25_25/0.4)] sm:p-7">
        <header>
          <div className="mb-3.5 flex flex-wrap items-center gap-2">
            <Tag tone={kind.tone}>{kind.label}</Tag>
            {open ? <DueLabel expiresAt={row.expiresAt} className="text-xs" /> : null}
            {row.folio ? <span className="ml-auto font-mono text-xs tracking-[0.12em] text-muted-foreground">{row.folio}</span> : null}
          </div>
          <h2 className="text-balance text-2xl font-semibold leading-tight tracking-[-0.02em]">{row.caseTitle || row.documentTitle}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {row.requestedByName ? `Enviado por ${row.requestedByName}` : "Enviado"} el {day.format(new Date(row.createdAt))}.
          </p>
        </header>

        {signers.length > 0 ? (
          <ol aria-label="Firmantes" className="space-y-0">
            {signers.map((s, i) => {
              const done = s.status === "FIRMADO";
              const rejected = s.status === "RECHAZADO";
              const turn = !done && !rejected && open && (row.order === "SECUENCIAL" ? s.signerId === row.currentSignerId : true);
              const text = done ? "Firmó" : rejected ? "Rechazó" : turn ? (row.actionable && s.signerId === row.currentSignerId ? "Te toca a ti" : "Le toca ahora") : open ? "Firma después" : "No firmó";
              return (
                <motion.li
                  key={`${s.signerId}-${i}`}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.5, ease: EASE_OUT, delay: 0.08 + i * 0.06 }}
                  className="relative flex gap-3.5 pb-4 last:pb-0"
                >
                  {i < signers.length - 1 ? <span aria-hidden className={cn("absolute left-[13.5px] top-8 bottom-1 w-px", done ? "bg-primary/60" : "bg-border")} /> : null}
                  <span
                    aria-hidden
                    className={cn(
                      "relative grid size-7 shrink-0 place-items-center rounded-full",
                      done && "bg-primary text-primary-foreground",
                      rejected && "bg-foreground text-background",
                      turn && "bg-foreground",
                      !done && !rejected && !turn && "shadow-[inset_0_0_0_1.5px_#c9cec6]",
                    )}
                  >
                    {done ? <Check className="size-3.5" strokeWidth={2.6} /> : null}
                    {rejected ? <X className="size-3.5" strokeWidth={2.6} /> : null}
                    {turn ? <span className="size-2 rounded-full bg-primary motion-safe:animate-pulse" /> : null}
                  </span>
                  <div className="min-w-0 pt-0.5">
                    <p className="truncate text-sm font-semibold">{signerLabel(s)}</p>
                    <p className={cn("text-[13px]", turn ? "text-foreground" : "text-muted-foreground")}>{text}</p>
                  </div>
                  {onCancel && turn && !(row.actionable && s.signerId === row.currentSignerId) ? (
                    <ResendLink key={row.signatureRequestId} requestId={row.signatureRequestId} signerId={s.signerId} name={signerLabel(s)} />
                  ) : null}
                </motion.li>
              );
            })}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">{statusSentence(row)}</p>
        )}

        <div className="rounded-2xl bg-canvas px-4 py-3.5 text-[13px] leading-relaxed text-muted-foreground">
          {closed ? (
            verification.isLoading ? (
              <p>Verificando el expediente…</p>
            ) : verification.data?.valid ? (
              <p className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-green-ink" aria-hidden />
                <span>
                  <strong className="font-semibold text-foreground">Íntegro.</strong> El verificador del servidor lo confirmó.
                </span>
              </p>
            ) : verification.data ? (
              <p className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-foreground" aria-hidden />
                <span>
                  <strong className="font-semibold text-foreground">No se pudo confirmar la integridad.</strong>{" "}
                  {verification.data.mismatches.join(", ") || "Revisa el expediente completo."}
                </span>
              </p>
            ) : (
              <p>Este sobre aún no tiene expediente sellado.</p>
            )
          ) : (
            <p className="flex items-start gap-2.5">
              <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>El PDF está congelado. Cada firma queda sellada y la integridad se confirma al completarse.</span>
            </p>
          )}
          {doc.data?.hash ? (
            <p className="mt-2.5 flex items-center justify-between gap-3 border-t border-foreground/[0.07] pt-2.5 text-xs">
              <span>SHA-256 del original</span>
              <code className="font-mono tabular-nums text-foreground" title={doc.data.hash}>
                {shortHash(doc.data.hash)}
              </code>
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {row.actionable ? <PillCta href={`/documents/${row.documentId}/firmar`}>Firmar ahora</PillCta> : null}
          <Link
            href={`/documents/${row.documentId}` as Route}
            className={cn(
              "inline-flex h-11 items-center rounded-full px-5 text-sm font-medium outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-ring",
              row.actionable ? "shadow-[inset_0_0_0_1px_rgb(25_25_25/0.2)] hover:bg-foreground/[0.04]" : "bg-foreground text-background hover:bg-[#2a2a2a]",
            )}
          >
            {row.actionable ? "Ver expediente" : "Abrir expediente"}
          </Link>
        </div>

        <details className="group border-t border-foreground/[0.07] pt-4">
          <summary className="flex min-h-9 cursor-pointer list-none items-center text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            Línea de evidencia
            <span className="ml-2 text-xs font-normal tabular-nums text-muted-foreground">{audit.isLoading ? "" : events.length}</span>
            <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform duration-300 group-open:rotate-180" aria-hidden />
          </summary>
          {audit.isLoading ? (
            <p className="mt-3 text-sm text-muted-foreground">Cargando eventos…</p>
          ) : events.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Todavía no hay eventos registrados para este sobre.</p>
          ) : (
            <ol className="mt-3">
              {events.map((e, i) => (
                <li key={`${e.action}-${e.createdAt}-${i}`} className="relative flex gap-3 pb-4 last:pb-0">
                  {i < events.length - 1 ? <span aria-hidden className="absolute left-[4.5px] top-3 h-full w-px bg-border" /> : null}
                  <span aria-hidden className="relative mt-1.5 size-[10px] shrink-0 rounded-full bg-primary" />
                  <div className="min-w-0">
                    <p className="text-sm">{auditLabel(e.action)}</p>
                    <p className="text-xs tabular-nums text-muted-foreground">{time.format(new Date(e.createdAt))}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </details>

        {row.actionable ? <DelegateBox key={`d-${row.signatureRequestId}`} signatureRequestId={row.signatureRequestId} onDone={() => onDelegated?.()} /> : null}

        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="w-fit rounded text-sm text-muted-foreground underline-offset-4 outline-none hover:text-destructive hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            Cancelar este envío
          </button>
        ) : null}
      </div>
    </section>
  );
}
