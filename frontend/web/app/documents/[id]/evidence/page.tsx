"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Download, FolderArchive, RefreshCcw } from "lucide-react";
import { motion } from "motion/react";

import { Certificate } from "@/components/evidence/certificate";
import { CheckList, ConsentSteps, CustodySteps, EventSteps, OfflineCheck } from "@/components/evidence/evidence-panels";
import { HashChip } from "@/components/evidence/hash-chip";
import { AppShell } from "@/components/layout/app-shell";
import { Accordion, CTA, CTA_DOT } from "@/components/new/ficha";
import { Skeleton } from "@/components/ui/skeleton";
import { documentName, signerName } from "@/libs/document-desk";
import { TRUST_NOTE, checkRows, verdictOf } from "@/libs/evidence-checks";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { fetchDocument } from "@/services/documents-service";
import { evidenceCertificateUrl, evidenceDossierUrl, fetchEvidenceForRequest, verifyEvidenceManifest } from "@/services/evidence-service";
import { fetchSignatureRequestsForDocument } from "@/services/signature-requests-service";

interface AuditEvent {
  action: string;
  actorId: string;
  actorName?: string | null;
  createdAt: string;
}

const when = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const hour = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" });

const soft =
  "inline-flex min-h-[52px] items-center justify-center gap-2.5 rounded-full bg-foreground/[0.06] px-6 text-[15px] font-semibold outline-none transition-[background-color,transform] duration-200 hover:bg-foreground/[0.11] focus-visible:ring-2 focus-visible:ring-brand-green-ink active:scale-[0.98] disabled:opacity-60 [&_svg]:size-[18px]";

export default function EvidencePage({ params }: { params: Promise<{ id: string }> }) {
  const { id: documentId } = use(params);

  const documentQuery = useQuery({ queryKey: ["document", documentId], queryFn: () => fetchDocument(documentId) });
  const requestsQuery = useQuery({
    queryKey: ["signature-requests", "document", documentId],
    queryFn: () => fetchSignatureRequestsForDocument(documentId),
  });

  const request = requestsQuery.data?.[0];
  const completed = request?.status === "COMPLETADA";

  const manifestQuery = useQuery({
    queryKey: ["evidence", "by-request", request?.id],
    queryFn: () => fetchEvidenceForRequest(request!.id),
    enabled: Boolean(request?.id) && completed,
  });
  const manifest = manifestQuery.data ?? null;

  // El veredicto sale del verificador del servidor, que recalcula todo en cada consulta.
  const verification = useQuery({
    queryKey: ["evidence-verify", manifest?.manifestId],
    queryFn: () => verifyEvidenceManifest(manifest!.manifestId),
    enabled: Boolean(manifest),
    staleTime: 0,
  });

  const audit = useQuery({
    queryKey: ["audit", request?.id],
    queryFn: () => apiClient.get<AuditEvent[]>(`/process-audit?signatureRequestId=${encodeURIComponent(request!.id)}`),
    enabled: Boolean(request?.id),
  });

  const names = useMemo(() => {
    const map = new Map<string, string>();
    request?.signers.forEach((s) => s.name && map.set(s.signerId, s.name));
    return map;
  }, [request]);
  const nameOf = (actorId: string) => names.get(actorId) ?? actorId;

  const filename = documentQuery.data?.filename;
  const title = filename ? documentName(filename) : "Documento";
  const loading = documentQuery.isLoading || requestsQuery.isLoading || (completed && manifestQuery.isLoading);
  const failedToLoad = requestsQuery.isError || manifestQuery.isError;
  const events = audit.data ?? [];

  const result = verification.isError ? undefined : verification.data;
  const verdict = verdictOf(result);
  const rows = checkRows(result?.checks);
  const applicable = rows.filter((r) => r.state !== "absent");
  const passed = applicable.filter((r) => r.state === "pass").length;
  const signers = (request?.signers ?? []).map((s) => ({ name: signerName(s), role: s.role, status: s.status, method: s.usedMethod, signedAt: s.signedAt }));

  const [open, setOpen] = useState<Record<string, boolean>>({ pasos: true });
  const panel = (id: string) => ({ open: Boolean(open[id]), onOpenChange: (v: boolean) => setOpen((o) => ({ ...o, [id]: v })) });

  return (
    <AppShell title={`Evidencia de ${title}`} wide>
      <div className="mx-auto max-w-[1280px] pb-16 min-[106.25rem]:max-w-[1432px]">
        <Link
          href={`/documents/${documentId}`}
          className="mb-3 inline-flex min-h-11 max-w-full items-center gap-2 rounded-md text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
        >
          <ArrowLeft className="size-4 shrink-0" strokeWidth={1.75} aria-hidden /> <span className="truncate">{title}</span>
        </Link>

        {loading ? (
          <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_420px]" aria-busy aria-label="Cargando la evidencia">
            <Skeleton className="h-[600px] rounded-md" />
            <Skeleton className="h-96 rounded-[28px]" />
          </div>
        ) : failedToLoad ? (
          <div role="alert" className="rounded-[28px] bg-background p-8">
            <p className="text-xl font-medium tracking-[-0.02em]">No pudimos cargar la evidencia.</p>
            <button type="button" className={cn(soft, "mt-5")} onClick={() => (requestsQuery.isError ? requestsQuery.refetch() : manifestQuery.refetch())}>
              Reintentar
            </button>
          </div>
        ) : !completed || !manifest ? (
          <div className="grid items-start gap-x-12 gap-y-8 xl:grid-cols-[minmax(0,1fr)_420px]">
            <Certificate
              eyebrow="Evidencia de firma"
              title={title}
              lead={
                request
                  ? completed
                    ? "Todos firmaron. El expediente se está sellando y su constancia aparecerá aquí."
                    : request.status === "PENDIENTE" || request.status === "EN_FIRMA"
                      ? "El documento está congelado y su huella ya no puede cambiar. La constancia se emite cuando todos firmen."
                      : "Esta solicitud se cerró sin todas las firmas, por eso no hay constancia."
                  : "Este documento todavía no se envía a firma. Al enviarlo, el original se congela con su huella."
              }
              signers={signers}
              footer={
                documentQuery.data?.hash ? (
                  <>
                    <span className="text-[15px] text-muted-foreground">Huella SHA-256 del original</span>
                    <HashChip value={documentQuery.data.hash} label="la huella SHA-256 del original" />
                  </>
                ) : null
              }
            />
            <TrustNote />
          </div>
        ) : (
          <div className="grid items-start gap-x-12 gap-y-8 xl:grid-cols-[minmax(0,1fr)_420px]">
            <Certificate
              eyebrow="Constancia de firma"
              title={title}
              sealed={verdict.kind === "intact"}
              lead={
                verification.isError ? (
                  "No pudimos consultar al verificador, así que por ahora no afirmamos que el expediente sea íntegro."
                ) : verdict.kind === "intact" ? (
                  <>
                    El documento y {signers.length === 1 ? "su firma" : `sus ${signers.length} firmas`} no han cambiado desde que se selló el expediente.{" "}
                    {applicable.length > 0 ? `Pasaron ${passed} de ${applicable.length} comprobaciones` : "Se comprobó"}, hoy a las {hour.format(new Date(verification.dataUpdatedAt)).replace(/\.$/, "")}.
                  </>
                ) : (
                  `${verdict.title}${verdict.kind === "failed" ? "." : ""} ${verdict.detail}`
                )
              }
              signers={signers}
              footer={
                <>
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1">
                    <span className="text-[15px] text-muted-foreground">Expediente</span>
                    <span className="break-all font-mono text-[15px]">{manifest.manifestId}</span>
                  </span>
                  <HashChip value={manifest.originalHash} label="la huella SHA-256 del original" />
                </>
              }
            >
              {verdict.kind === "failed" && result?.mismatches.length ? (
                <div className="mt-6 rounded-[18px] bg-destructive/[0.07] p-5">
                  <p className="text-[15px] font-semibold">Diferencias que reportó el servidor</p>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-[15px]">
                    {result.mismatches.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Certificate>

            <motion.aside aria-label="Descargas y detalle" className="min-w-0" initial={{ opacity: 0, y: 26 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.15, ease: EASE_OUT }}>
              <div className="mb-6 grid gap-2.5">
                <a href={evidenceCertificateUrl(manifest.manifestId)} download className={cn(CTA, "justify-between")}>
                  Descargar el certificado
                  <span className={CTA_DOT}>
                    <Download className="size-[17px]" strokeWidth={1.8} aria-hidden />
                  </span>
                </a>
                <a href={evidenceDossierUrl(manifest.manifestId)} download className={soft}>
                  <FolderArchive strokeWidth={1.6} aria-hidden /> Expediente completo (ZIP)
                </a>
                <button type="button" className={soft} onClick={() => verification.refetch()} disabled={verification.isFetching}>
                  <RefreshCcw className={cn(verification.isFetching && "animate-spin")} strokeWidth={1.6} aria-hidden />
                  {verification.isFetching ? "Verificando…" : "Verificar de nuevo"}
                </button>
              </div>
              <div className="rounded-[28px] bg-background px-6 py-1 shadow-[0_0_0_1px_rgb(25_25_25/0.04),0_32px_64px_-44px_rgb(25_25_25/0.35)] sm:px-[30px] [&>section:first-child]:border-t-0">
                {rows.length > 0 ? (
                  <Accordion title={applicable.length === 1 ? "La comprobación" : `Las ${applicable.length} comprobaciones`} summary={passed === applicable.length ? "Todas pasaron" : `Pasaron ${passed} de ${applicable.length}`} {...panel("checks")}>
                    <CheckList
                      rows={rows}
                      detail={{
                        documentHash: <HashChip value={manifest.originalHash} label="la huella del documento" />,
                        packageHash: <HashChip value={manifest.packageHash} label="la huella del paquete" />,
                        timestamp: (
                          <p className="text-sm text-muted-foreground">
                            {manifest.timestampProvider}, {when.format(new Date(manifest.timestampIssuedAt))}
                          </p>
                        ),
                      }}
                    />
                  </Accordion>
                ) : null}
                {manifest.chainOfCustody.length > 0 ? (
                  <Accordion title="Paso a paso" summary={manifest.chainOfCustody.length === 1 ? "1 evento con su huella" : `${manifest.chainOfCustody.length} eventos encadenados`} {...panel("pasos")}>
                    <CustodySteps custody={manifest.chainOfCustody} nameOf={nameOf} />
                  </Accordion>
                ) : null}
                {events.length > 0 ? (
                  <Accordion title="Bitácora" summary={events.length === 1 ? "1 movimiento" : `${events.length} movimientos`} {...panel("bitacora")}>
                    <EventSteps events={events} nameOf={nameOf} />
                  </Accordion>
                ) : null}
                {manifest.consentRecords.length > 0 ? (
                  <Accordion title="Consentimientos" summary={manifest.consentRecords.length === 1 ? "1 persona aceptó firmar" : `${manifest.consentRecords.length} personas aceptaron firmar`} {...panel("consentimientos")}>
                    <ConsentSteps consents={manifest.consentRecords} nameOf={nameOf} />
                  </Accordion>
                ) : null}
                <Accordion title="Compruébalo sin Prestige" summary="El ZIP trae su propio verificador" {...panel("offline")}>
                  <OfflineCheck />
                </Accordion>
              </div>
              <TrustNote className="mt-6 px-1" />
            </motion.aside>
          </div>
        )}
      </div>
    </AppShell>
  );
}

function TrustNote({ className }: { className?: string }) {
  return (
    <p className={cn("text-sm leading-relaxed text-muted-foreground", className)}>
      <span className="font-semibold text-foreground">Lo que este expediente no es. </span>
      {TRUST_NOTE}
    </p>
  );
}
