"use client";

import { use, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, Download, History, MessageSquare, Paperclip, PenLine, Users } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { PresenceIndicator } from "@/components/documents/presence-indicator";
import { CaseAttachments, useCaseAttachments } from "@/components/documents/case-attachments";
import { CommentThread, useComments } from "@/components/documents/comment-thread";
import { HistoryPanel, PanelTitle, SignersPanel, softButton, type AuditEvent } from "@/components/documents/desk-panels";
import type { Pdf } from "@/components/documents/pdf-sheet";
import { SPRING } from "@/components/new/ficha";
import { SignMethodDialog } from "@/components/signature/sign-method-dialog";
import { planSigning } from "@/libs/signing-plan";
import type { MultilateralMaterial } from "@/libs/multilateral-material";
import { useOneShot } from "@/libs/use-one-shot";
import { useSession } from "@/store/session-store";
import { deskSummary, documentName, mySigner } from "@/libs/document-desk";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { signerBlockedBy } from "@/libs/signing-turn";
import { useDocumentRealtime } from "@/hooks/use-document-realtime";
import { fetchDocument, documentContentUrl } from "@/services/documents-service";
import { runMultilateralSign } from "@/libs/multilateral-flow";
import { describeRule, remainingAfterSign } from "@/libs/method-rule";
import {
  beginMultilateral,
  cancelRequest,
  fetchConsentText,
  fetchSignatureRequestsForDocument,
  fetchSigningCapabilities,
  signRequest,
  verifyInternalPasskey,
} from "@/services/signature-requests-service";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiClient } from "@/services/api-client";
import type { SignatureMethod } from "@/libs/types";

// react-pdf solo existe en el navegador.
const PdfSheet = dynamic(() => import("@/components/documents/pdf-sheet").then((m) => m.PdfSheet), { ssr: false });
const PdfThumbs = dynamic(() => import("@/components/documents/pdf-sheet").then((m) => m.PdfThumbs), { ssr: false });
const Pager = dynamic(() => import("@/components/new/pdf-preview").then((m) => m.Pager), { ssr: false });

const dockCta =
  "group/cta ml-1 inline-flex h-[52px] shrink-0 items-center gap-3 rounded-full bg-primary pl-5 pr-1.5 text-[15px] font-semibold text-foreground outline-none transition-[background-color,transform] duration-300 hover:bg-[#93cc11] focus-visible:ring-2 focus-visible:ring-white active:scale-[0.98] disabled:opacity-60";
const dockDot = "grid size-10 place-items-center rounded-full bg-foreground text-background transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/cta:translate-x-0.5";

type Panel = "firmas" | "comentarios" | "anexos" | "historia";

export default function DocumentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: documentId } = use(params);
  const { signerId } = useSession();
  const queryClient = useQueryClient();

  const documentQuery = useQuery({
    queryKey: ["document", documentId],
    queryFn: () => fetchDocument(documentId),
  });

  const requestsQuery = useQuery({
    queryKey: ["signature-requests", "document", documentId],
    queryFn: () => fetchSignatureRequestsForDocument(documentId),
  });

  const { presentActors } = useDocumentRealtime(documentId);

  const request = requestsQuery.data?.[0];
  const me = request ? mySigner(request.signers, signerId) : undefined;
  // Secuencial: firmante anterior aún pendiente que bloquea mi turno (o null).
  const blockedBy = request ? signerBlockedBy(request, signerId) : null;
  const open = request?.status === "PENDIENTE" || request?.status === "EN_FIRMA";
  const canSignNow = open && me?.status === "PENDIENTE" && !blockedBy;

  // URL same-origin al PDF.
  const pdfUrl = documentContentUrl(documentId);
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [page, setPage] = useState(1);
  const [panel, setPanel] = useState<Panel>("firmas");
  const panelRef = useRef<HTMLElement>(null);

  const [methodDialogOpen, setMethodDialogOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const consentQuery = useQuery({
    queryKey: ["consent-text"],
    queryFn: fetchConsentText,
  });
  const capsQuery = useQuery({
    queryKey: ["signing-capabilities"],
    queryFn: fetchSigningCapabilities,
  });

  const cancelMutation = useMutation({
    mutationFn: () => {
      if (!request) throw new Error("No hay solicitud");
      return cancelRequest(request.id, signerId);
    },
    onSuccess: () => {
      toast.success("Solicitud cancelada.");
      queryClient.invalidateQueries({ queryKey: ["signature-requests", "document", documentId] });
      queryClient.invalidateQueries({ queryKey: ["inbox", signerId] });
      queryClient.invalidateQueries({ queryKey: ["sent", signerId] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "No se pudo cancelar.");
    },
  });

  const multilateralMaterial = useOneShot<MultilateralMaterial>();
  const signMutation = useMutation({
    mutationFn: (payload: {
      method: SignatureMethod;
      autograph?: Blob;
      consentAccepted: boolean;
      passkeyAssertionId?: string;
    }) => {
      if (!request) throw new Error("No hay solicitud de firma para este documento");
      const requestId = request.id;
      const signWith = (multilateralPkcs7?: string) =>
        signRequest(
          requestId,
          {
            method: payload.method,
            consentAccepted: payload.consentAccepted,
            passkeyAssertionId: payload.passkeyAssertionId,
            multilateralPkcs7,
          },
          payload.autograph,
        );
      // La llave y la contraseña no viajan como `variables` de la mutación (React Query las retendría) ni al BFF:
      // se firma el hash aquí, en el navegador, y solo viaja el PKCS#7.
      const material = multilateralMaterial.take();
      if (payload.method === "MULTILATERAL" && material) {
        return runMultilateralSign({ material, begin: (cert) => beginMultilateral(requestId, cert, payload.passkeyAssertionId, payload.consentAccepted), sign: signWith });
      }
      return signWith();
    },
    onSuccess: (result) => {
      const remaining = remainingAfterSign(result);
      toast.success(
        remaining.length
          ? `Firma registrada. Te falta: ${describeRule(remaining)}.`
          : "Documento firmado. El trazo queda dentro del recuadro verde.",
      );
      setMethodDialogOpen(false);
      queryClient.invalidateQueries({ queryKey: ["signature-requests", "document", documentId] });
      queryClient.invalidateQueries({ queryKey: ["document-content", documentId] });
      queryClient.invalidateQueries({ queryKey: ["inbox", signerId] });
      queryClient.invalidateQueries({ queryKey: ["audit", request?.id] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "No se pudo firmar el documento.");
    },
    // Haya salido bien o mal, no queda material de firma sin consumir.
    onSettled: () => void multilateralMaterial.take(),
  });

  const auditQuery = useQuery({
    queryKey: ["audit", request?.id],
    enabled: Boolean(request?.id),
    queryFn: () =>
      apiClient.get<AuditEvent[]>(`/signature-requests/${request!.id}/audit`),
  });

  const comments = useComments(documentId);
  const attachments = useCaseAttachments(documentQuery.data?.caseId);
  const files = attachments.data ?? [];

  const filename = documentQuery.data?.filename;
  const title = filename ? documentName(filename) : "Documento";
  const signed = request?.signers.filter((s) => s.status === "FIRMADO").length ?? 0;
  const tabs: { id: Panel; label: string; icon: typeof Users; count?: string }[] = [
    { id: "firmas", label: "Firmas", icon: Users, count: request ? `${signed} de ${request.signers.length}` : undefined },
    { id: "comentarios", label: "Comentarios", icon: MessageSquare, count: comments.data?.length ? String(comments.data.length) : undefined },
    { id: "anexos", label: "Anexos", icon: Paperclip, count: files.length ? String(files.length) : undefined },
    { id: "historia", label: "Historia", icon: History },
  ];

  function show(id: Panel) {
    setPanel(id);
    // En pantallas angostas el panel queda debajo de la hoja: se baja hasta él.
    if (window.matchMedia("(max-width: 1023px)").matches) requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <AppShell title={title} wide tone="sage">
      <div className="mx-auto grid max-w-[1656px] grid-cols-[minmax(0,1fr)] items-start gap-x-10 gap-y-7 pb-16 lg:grid-cols-[minmax(0,1fr)_360px] min-[93.75rem]:grid-cols-[280px_minmax(0,900px)_400px] min-[93.75rem]:justify-between">
        <div className="lg:col-span-2 min-[93.75rem]:sticky min-[93.75rem]:top-24 min-[93.75rem]:col-span-1">
          <Link
            href="/documentos"
            className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium text-[#3d474e] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
          >
            <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden /> Mis documentos
          </Link>
          <h1 className="mt-1 text-pretty break-words text-[30px] font-medium leading-[1.12] tracking-[-0.03em]">{title}</h1>
          <p className="mt-2.5 max-w-[60ch] text-pretty text-base leading-normal text-[#3d474e]">
            {requestsQuery.isLoading ? "Abriendo el expediente…" : requestsQuery.isError ? "No pudimos cargar las firmas de este documento." : deskSummary(request, me, blockedBy)}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <a href={pdfUrl} download={filename} className={softButton}>
              <Download strokeWidth={1.75} aria-hidden /> Descargar
            </a>
            <PresenceIndicator actors={presentActors} />
          </div>
          {pdf ? <PdfThumbs pdf={pdf} page={page} onPage={setPage} className="mt-9 hidden pl-1.5 min-[93.75rem]:flex" /> : null}
        </div>

        <section aria-label="Documento" className="min-w-0">
          <PdfSheet url={pdfUrl} title={title} page={page} max={900} onPdf={setPdf} />
          {pdf && pdf.numPages > 1 ? (
            <div className="mt-3 flex justify-center">
              <Pager page={page} total={pdf.numPages} onGo={(n) => setPage(Math.min(Math.max(n, 1), pdf.numPages))} />
            </div>
          ) : null}
        </section>

        <aside ref={panelRef} aria-label="Detalle del documento" className="min-w-0 scroll-mt-24 lg:sticky lg:top-24">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={panel}
              initial={{ opacity: 0, y: 22, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={{ duration: 0.45, ease: EASE_OUT }}
              className="rounded-[28px] bg-background p-6 shadow-[0_0_0_1px_rgb(25_25_25/0.04),0_32px_64px_-40px_rgb(25_25_25/0.45)] sm:p-7 lg:max-h-[calc(100dvh-220px)] lg:overflow-y-auto"
            >
              {panel === "firmas" ? (
                <SignersPanel request={request} documentId={documentId} me={me} onCancel={() => setConfirmCancel(true)} cancelling={cancelMutation.isPending} />
              ) : panel === "comentarios" ? (
                <>
                  <PanelTitle>Comentarios</PanelTitle>
                  <div className="mt-4">
                    <CommentThread documentId={documentId} />
                  </div>
                </>
              ) : panel === "anexos" ? (
                <>
                  <PanelTitle>Anexos</PanelTitle>
                  <div className="mt-4">{attachments.isLoading ? <p className="text-[15px] text-muted-foreground">Cargando anexos…</p> : <CaseAttachments items={files} />}</div>
                </>
              ) : (
                <HistoryPanel events={auditQuery.data ?? []} loading={auditQuery.isLoading} failed={auditQuery.isError} signers={request?.signers ?? []} />
              )}
            </motion.div>
          </AnimatePresence>
        </aside>
      </div>

      <div className="pointer-events-none fixed bottom-3 left-3 right-[calc(0.75rem+var(--companion,0px))] z-20 flex justify-center sm:bottom-6">
        <div role="toolbar" aria-label="Acciones del documento" className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-foreground p-2 text-background shadow-[0_30px_60px_-20px_rgb(25_25_25/0.6)] max-sm:w-full max-sm:justify-between">
          {tabs.map((t) => {
            const on = panel === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                aria-label={t.count ? `${t.label}, ${t.count}` : t.label}
                onClick={() => show(t.id)}
                className="relative flex h-[52px] items-center gap-2.5 rounded-full px-3 text-[15px] font-medium outline-none transition-colors duration-200 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary md:px-[18px]"
              >
                {on ? <motion.span layoutId="mesa-panel" aria-hidden transition={SPRING} className="absolute inset-0 rounded-full bg-white/15" /> : null}
                <t.icon className="relative size-[18px]" strokeWidth={1.6} aria-hidden />
                <span className="relative hidden md:inline">{t.label}</span>
                {t.count ? <span className={cn("relative whitespace-nowrap text-sm tabular-nums text-[#c9cfc6]", t.id === "firmas" ? "hidden md:inline" : "hidden sm:inline")}>{t.count}</span> : null}
              </button>
            );
          })}
          {canSignNow ? (
            <button type="button" onClick={() => setMethodDialogOpen(true)} disabled={signMutation.isPending} className={dockCta}>
              {signMutation.isPending ? "Firmando…" : "Firmar"}
              <span className={dockDot}>
                <PenLine className="size-[17px]" strokeWidth={1.8} aria-hidden />
              </span>
            </button>
          ) : request?.status === "COMPLETADA" ? (
            <Link href={`/documents/${documentId}/evidence`} className={dockCta}>
              <span>
                <span className="max-sm:sr-only">Ver </span>
                <span className="max-sm:capitalize">evidencia</span>
              </span>
              <span className={dockDot}>
                <ArrowRight className="size-[17px]" strokeWidth={2} aria-hidden />
              </span>
            </Link>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancelar solicitud"
        description="El flujo se detiene y los firmantes pendientes dejan de verla en bandeja."
        confirmLabel="Cancelar solicitud"
        destructive
        pending={cancelMutation.isPending}
        onConfirm={() => {
          cancelMutation.mutate();
          setConfirmCancel(false);
        }}
      />
      {request ? (
        <SignMethodDialog
          open={methodDialogOpen}
          onOpenChange={setMethodDialogOpen}
          allowedMethods={request.methods}
          allowedMethodsNow={
            planSigning({
              rule: me?.methodRule,
              pending: me?.pendingSteps,
              completed: me?.completedMethods,
              requestMethods: request.methods,
              allowedNow: me?.allowedMethodsNow ?? request.allowedMethodsNow,
            }).now
          }
          consentText={consentQuery.data}
          requirePasskey={request.requirePasskey}
          needsCeremony={Boolean(
            (request.otpChannel && request.otpChannel !== "NONE") ||
              request.requireIdScan ||
              request.requirePasskey ||
              request.requireIneValidation ||
              request.requireLiveness ||
              (me?.pendingSteps?.length ?? 0) > 1,
          )}
          ceremonyHref={`/documents/${request.documentId}/firmar`}
          onVerifyPasskey={() => verifyInternalPasskey(request.id)}
          biometricReady={capsQuery.data?.find((c) => c.method === "BIOMETRICA")?.configured}
          isSubmitting={signMutation.isPending}
          onConfirm={({ multilateral, ...payload }) => {
            if (multilateral) multilateralMaterial.put(multilateral);
            signMutation.mutate(payload);
          }}
        />
      ) : null}
    </AppShell>
  );
}
