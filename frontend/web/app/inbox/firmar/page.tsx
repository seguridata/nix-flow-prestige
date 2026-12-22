"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, BookOpen, Check, Files, Loader2, PenLine, ShieldCheck, X } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { SPRING } from "@/components/new/ficha";
import { AutographPad } from "@/components/signature/autograph-pad";
import { IdScanStep } from "@/components/signature/ceremony-steps";
import { SessionChecks } from "@/components/signature/session-checks";
import { ConsentCheck, MethodOption, SIGNING_METHOD_TEXT } from "@/components/signature/signing-parts";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { documentName } from "@/libs/document-desk";
import { EASE_OUT } from "@/libs/motion";
import { planSigning } from "@/libs/signing-plan";
import { useSigningSession } from "@/hooks/use-signing-session";
import { describeRule, remainingAfterSign } from "@/libs/method-rule";
import { signerBlockedBy } from "@/libs/signing-turn";
import type { SignatureMethod, SignatureRequest } from "@/libs/types";
import { fetchInbox } from "@/services/inbox-service";
import {
  fetchConsentText,
  fetchSignatureRequestsForDocument,
  fetchSigningCapabilities,
  signRequest,
} from "@/services/signature-requests-service";
import { internalSigningSessionApi, isSessionGone, sessionSatisfies } from "@/services/signing-session-service";
import { documentContentUrl } from "@/services/documents-service";
import { useSession } from "@/store/session-store";
import { cn } from "@/libs/utils";

/**
 * Firmar varios documentos juntos, como hojas sobre una mesa: tocar una hoja la sella como revisada y la mete al lote.
 * Desde la barra se verifica la identidad UNA vez (INE, código y passkey de la sesión
 * de firma, que cubre exactamente los documentos elegidos) y se firma cada uno con el mismo método. Solo métodos que
 * no piden algo distinto por documento; SSH, videofirma, multilateral y biométrica se firman en su pantalla.
 */
const BATCH_METHODS: SignatureMethod[] = ["ACCEPT", "PASSKEY", "AUTOGRAFA", "DIGITAL", "CERTIFICADO_UNICO"];
const MAX_DOCUMENTS = 50;

type Outcome = { state: "ok" | "partial" | "error"; text: string };

interface Candidate {
  requestId: string;
  documentId: string;
  title: string;
  /** Quién lo pide y cuándo vence. */
  note: string;
  usable: SignatureMethod[];
  request: SignatureRequest;
}

type Panel = "identidad" | "firma" | null;

const BatchSheet = dynamic(() => import("@/components/signature/batch-sheet").then((m) => m.BatchSheet), { ssr: false });
const PdfSheet = dynamic(() => import("@/components/documents/pdf-sheet").then((m) => m.PdfSheet), { ssr: false });
const Pager = dynamic(() => import("@/components/new/pdf-preview").then((m) => m.Pager), { ssr: false });

const count = (n: number) => `${n} ${n === 1 ? "documento" : "documentos"}`;
const dueDate = (iso: string) => new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short" }).replace(".", "");

export default function FirmarVariosPage() {
  const { signerId } = useSession();
  const queryClient = useQueryClient();
  // Hojas selladas: revisadas y dentro del lote.
  const [stamped, setStamped] = useState<ReadonlySet<string>>(new Set());
  // El lote en firma. Se guarda completo porque lo ya firmado desaparece de la Bandeja.
  const [locked, setLocked] = useState<Candidate[] | null>(null);
  const [reading, setReading] = useState<Candidate | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [pickedMethod, setMethod] = useState<SignatureMethod | null>(null);
  const [stroke, setStroke] = useState<Blob | null>(null);
  const [dynamicStroke, setDynamicStroke] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});

  const inbox = useQuery({ queryKey: ["inbox", signerId], queryFn: () => fetchInbox(signerId) });
  const pending = useMemo(
    () =>
      (inbox.data ?? [])
        .filter((i) => i.myStatus === "PENDIENTE" && i.myTurn !== false && ["PENDIENTE", "EN_FIRMA"].includes(i.status))
        .slice(0, MAX_DOCUMENTS),
    [inbox.data],
  );
  const details = useQueries({
    queries: pending.map((i) => ({
      queryKey: ["signature-requests", i.documentId],
      queryFn: () => fetchSignatureRequestsForDocument(i.documentId),
    })),
  });
  const caps = useQuery({ queryKey: ["signing-capabilities"], queryFn: fetchSigningCapabilities });
  const consentText = useQuery({ queryKey: ["consent-text"], queryFn: fetchConsentText });
  const loadingDetails = details.some((d) => d.isLoading);

  const candidates: Candidate[] = useMemo(() => {
    const configured = new Set((caps.data ?? []).filter((c) => c.configured).map((c) => c.method));
    return pending.flatMap((item, idx) => {
      const request = (details[idx]?.data ?? []).find((r) => r.id === item.signatureRequestId);
      const me = request?.signers.find((s) => s.signerId === signerId || s.delegatedTo === signerId);
      if (!request || !me || signerBlockedBy(request, signerId)) return [];
      // Solo el paso actual de su regla (en orden): el lote nunca mezcla pasos.
      const now = planSigning({
        rule: me.methodRule,
        pending: me.pendingSteps,
        completed: me.completedMethods,
        requestMethods: request.methods,
        allowedNow: me.allowedMethodsNow ?? request.allowedMethodsNow,
      }).now;
      const usable = now.filter((m) => BATCH_METHODS.includes(m) && (configured.size === 0 || configured.has(m)));
      return [{ requestId: request.id, documentId: item.documentId, title: documentName(item.documentTitle), note: item.expiresAt ? `${item.requestedByName}. Vence el ${dueDate(item.expiresAt)}` : item.requestedByName, usable, request }];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, details.map((d) => d.dataUpdatedAt).join(","), caps.data, signerId]);

  const chosen = candidates.filter((c) => c.usable.length > 0 && stamped.has(c.requestId));
  const batch = locked ? locked.map((c) => candidates.find((n) => n.requestId === c.requestId) ?? c) : chosen;
  const lockedIds = locked?.map((c) => c.requestId) ?? [];
  const sheets = locked ? batch : candidates;

  // Métodos que sirven para al menos un documento del lote; los que no lo admiten se firman aparte.
  const methods = BATCH_METHODS.filter((m) => batch.some((c) => c.usable.includes(m)));
  const method = pickedMethod ?? (methods.length === 1 ? (methods[0] ?? null) : null);
  const coveredBy = (m: SignatureMethod | null) => (m ? batch.filter((c) => c.usable.includes(m)) : []);

  const sessionApi = useMemo(() => internalSigningSessionApi(), []);
  const signingSession = useSigningSession({
    api: sessionApi,
    enabled: lockedIds.length > 0,
    requestIds: lockedIds,
  });
  const session = signingSession.session;

  const needsPasskey = Boolean(session?.requirePasskey) || method === "PASSKEY";
  const otpChannels = session?.otp.map((o) => o.channel) ?? [];
  const verified =
    Boolean(session?.live) &&
    (!needsPasskey || sessionSatisfies(session, { passkey: true, otpChannel: null })) &&
    otpChannels.every((c) => sessionSatisfies(session, { passkey: false, otpChannel: c })) &&
    (!session?.requireIdScan || session.idScanCaptured);
  const targets = coveredBy(method).filter((c) => outcomes[c.requestId]?.state !== "ok");
  const canSign = verified && !!method && consent && targets.length > 0 && (method !== "AUTOGRAFA" || !!stroke) && !running;

  // Al quedar verificada la identidad, la barra pasa sola a la firma.
  const [wasVerified, setWasVerified] = useState(false);
  if (wasVerified !== verified) {
    setWasVerified(verified);
    if (verified && panel === "identidad") setPanel("firma");
  }

  function stamp(id: string, on = !stamped.has(id)) {
    const next = new Set(stamped);
    if (on) next.add(id);
    else next.delete(id);
    setStamped(next);
  }

  function start() {
    setLocked(chosen);
    setPanel("identidad");
  }

  function changeSelection() {
    if (session) void sessionApi.close(session.id).catch(() => undefined);
    setLocked(null);
    setPanel(null);
    setMethod(null);
    setStroke(null);
    setDynamicStroke(null);
    setConsent(false);
  }

  async function signAll() {
    if (!method || !session) return;
    setRunning(true);
    setPanel(null);
    for (const c of targets) {
      try {
        const result = await signRequest(
          c.requestId,
          { method, consentAccepted: true, signingSessionId: session.id },
          method === "AUTOGRAFA" ? stroke ?? undefined : undefined,
          method === "AUTOGRAFA" ? dynamicStroke : undefined,
        );
        const remaining = remainingAfterSign(result);
        setOutcomes((o) => ({
          ...o,
          [c.requestId]: remaining.length ? { state: "partial", text: `Parte firmada. Sigue: ${describeRule(remaining)}.` } : { state: "ok", text: "Firmado" },
        }));
      } catch (e) {
        setOutcomes((o) => ({ ...o, [c.requestId]: { state: "error", text: (e as Error).message } }));
        if (isSessionGone(e)) {
          await signingSession.refresh();
          break;
        }
      }
    }
    setRunning(false);
    setMethod(null);
    setStroke(null);
    setDynamicStroke(null);
    void queryClient.invalidateQueries({ queryKey: ["inbox", signerId] });
    for (const c of targets) void queryClient.invalidateQueries({ queryKey: ["signature-requests", c.documentId] });
  }

  const signedCount = Object.values(outcomes).filter((o) => o.state === "ok").length;
  const done = Boolean(locked) && batch.every((c) => outcomes[c.requestId]?.state === "ok");
  const loading = inbox.isLoading || loadingDetails;

  /** Lo único que falta, dicho en el botón; tocarlo lleva a donde se resuelve. */
  const next: { text: string; go: () => void; ready?: boolean; disabled?: boolean } = running
    ? { text: "Firmando…", go: () => undefined, disabled: true }
    : !locked
      ? chosen.length === 0
        ? { text: "Revisa una hoja", go: () => undefined, disabled: true }
        : { text: `Continuar con ${chosen.length}`, go: start, ready: true }
      : canSign
        ? { text: `Firmar ${count(targets.length)}`, go: () => void signAll(), ready: true }
        : !verified
          ? { text: "Verifica tu identidad", go: () => setPanel("identidad") }
          : !method
            ? { text: "Elige cómo firmar", go: () => setPanel("firma") }
            : targets.length === 0
              ? { text: "Elige otro tipo de firma", go: () => setPanel("firma") }
              : method === "AUTOGRAFA" && !stroke
                ? { text: "Traza tu firma", go: () => setPanel("firma") }
                : { text: "Falta tu consentimiento", go: () => setPanel("firma") };

  const heading = loading
    ? "Tus documentos por firmar"
    : done
      ? `Firmaste ${count(signedCount)}`
      : sheets.length === 0
        ? "No tienes documentos por firmar"
        : `${count(sheets.length)} ${sheets.length === 1 ? "espera" : "esperan"} tu firma`;
  const lead = loading
    ? "Estamos abriendo cada hoja."
    : done
      ? "Cada firma quedó en el expediente de su documento, con la prueba de tu verificación."
      : inbox.isError
        ? "No pudimos cargar tu Bandeja. Vuelve a intentarlo en un momento."
        : sheets.length === 0
          ? "Cuando algo espere tu firma, aparecerá aquí."
          : locked
            ? "Verifica tu identidad una vez y firma todos con el mismo tipo de firma."
            : "Toca cada hoja cuando la hayas revisado.";

  return (
    <AppShell title="Firmar varios documentos" wide tone="sage">
      <div className="mx-auto max-w-[1432px] pb-40">
        <header className="mx-auto max-w-[760px] text-center">
          <Link
            href="/inbox"
            className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-[#3d474e] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
          >
            <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden /> Bandeja
          </Link>
          <h1 className="mt-1 text-balance text-[34px] font-medium leading-[1.06] tracking-[-0.045em] sm:text-[52px]">{heading}</h1>
          <p className="mx-auto mt-3 max-w-[54ch] text-pretty text-lg leading-snug text-[#3d474e]" role="status">
            {lead}
          </p>
          {locked && signedCount === 0 && !running ? (
            <button
              type="button"
              onClick={changeSelection}
              className="mt-3 inline-flex min-h-11 items-center rounded-full px-4 text-[15px] font-medium underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
            >
              Cambiar la selección
            </button>
          ) : null}
        </header>

        {loading ? (
          <Loader2 className="mx-auto mt-16 size-6 animate-spin text-[#3d474e]" aria-hidden />
        ) : (
          <ul className="mt-12 flex flex-wrap items-start justify-center gap-x-[18px] gap-y-10 lg:gap-x-9">
            {sheets.map((c, i) => {
              const outcome = outcomes[c.requestId];
              const batchable = c.usable.length > 0 || Boolean(locked);
              const on = locked ? outcome?.state !== "error" : stamped.has(c.requestId);
              return (
                <motion.li
                  key={c.requestId}
                  initial={{ opacity: 0, y: 32 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.7, ease: EASE_OUT, delay: Math.min(i, 8) * 0.07 }}
                  className="w-[calc(50%-9px)] max-w-[331px] md:w-[calc((100%-36px)/3)] lg:w-[calc((100%-108px)/4)]"
                >
                  <div className="relative">
                    <button
                      type="button"
                      aria-pressed={on}
                      aria-label={batchable ? `Revisé ${c.title}` : `${c.title} se firma aparte`}
                      disabled={!batchable || Boolean(locked)}
                      onClick={() => stamp(c.requestId)}
                      className="group block w-full rounded-[2px] text-left outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-4 focus-visible:ring-offset-[#dfe4d8]"
                    >
                      <span
                        className={cn(
                          "block transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]",
                          batchable && !locked && "group-hover:-translate-y-2.5 group-hover:-rotate-[0.6deg] group-active:translate-y-0",
                          !batchable && "opacity-60",
                        )}
                      >
                        <BatchSheet url={documentContentUrl(c.documentId)} />
                      </span>
                    </button>
                    <AnimatePresence initial={false}>
                      {batchable && on ? (
                        <motion.span
                          aria-hidden
                          initial={{ scale: 0, rotate: -40 }}
                          animate={{ scale: 1, rotate: 0 }}
                          exit={{ scale: 0, rotate: -20, transition: { duration: 0.16 } }}
                          transition={{ type: "spring", stiffness: 420, damping: 22 }}
                          className="pointer-events-none absolute -right-2 -top-2 grid size-11 place-items-center rounded-full bg-primary text-foreground ring-[5px] ring-[#dfe4d8] lg:-right-3.5 lg:-top-3.5 lg:size-16"
                        >
                          {outcome?.state === "ok" ? <PenLine className="size-5 lg:size-7" strokeWidth={2} /> : <Check className="size-5 lg:size-[30px]" strokeWidth={2.6} />}
                        </motion.span>
                      ) : null}
                    </AnimatePresence>
                  </div>
                  <h2 className="mt-5 break-words text-pretty text-[17px] font-medium leading-tight tracking-[-0.015em] lg:text-[19px]">{c.title}</h2>
                  {outcome ? (
                    <p role="status" className={cn("mt-1 text-sm font-medium", outcome.state === "error" ? "text-destructive" : "text-foreground")}>
                      {outcome.text}
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-[#3d474e]">{batchable ? c.note : "Su tipo de firma se hace en su propia pantalla."}</p>
                  )}
                  {batchable ? (
                    <button type="button" onClick={() => setReading(c)} className={sheetLink}>
                      <BookOpen className="size-4" strokeWidth={1.75} aria-hidden /> Leer
                      <span className="sr-only">{c.title}</span>
                    </button>
                  ) : (
                    <Link href={`/documents/${c.documentId}/firmar`} className={sheetLink}>
                      <PenLine className="size-4" strokeWidth={1.75} aria-hidden /> Firmar aparte
                      <span className="sr-only">{c.title}</span>
                    </Link>
                  )}
                </motion.li>
              );
            })}
          </ul>
        )}
      </div>

      {!loading && sheets.length > 0 ? (
        <div className="pointer-events-none fixed bottom-3 left-3 right-[calc(0.75rem+var(--companion,0px))] z-[45] flex flex-col items-center gap-3.5 sm:bottom-6">
          {locked && !done ? (
            <>
              <DockPanel open={panel === "identidad"} label="Verifica tu identidad">
                <h2 className="text-[22px] font-medium tracking-[-0.02em]">Verifica tu identidad</h2>
                <p className="mb-4 mt-1 text-sm text-muted-foreground">Una vez para {batch.length === 1 ? "tu documento" : `los ${batch.length} documentos`}.</p>
                <div className="space-y-3">
                  {session?.requireIdScan && session.live ? (
                    <IdScanStep
                      capture={(front, back) => sessionApi.captureId!(session.id, front, back)}
                      captured={session.idScanCaptured}
                      onCaptured={() => void signingSession.refresh()}
                      note="Se guarda cifrada como evidencia en cada documento que la pide."
                    />
                  ) : null}
                  <SessionChecks
                    handle={signingSession}
                    needsPasskey={needsPasskey}
                    passkeyRequired={Boolean(session?.requirePasskey)}
                    otpChannels={otpChannels}
                  />
                  {session?.live && !needsPasskey && otpChannels.length === 0 && !session.requireIdScan ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <ShieldCheck className="size-4" aria-hidden /> Estos documentos no piden verificación adicional.
                    </p>
                  ) : null}
                </div>
              </DockPanel>

              <DockPanel open={panel === "firma"} label="Cómo firmas">
                <h2 className="mb-4 text-[22px] font-medium tracking-[-0.02em]">Cómo firmas</h2>
                <div className="space-y-2.5">
                  {methods.map((m) => {
                    const covered = coveredBy(m).length;
                    return (
                      <MethodOption
                        key={m}
                        selected={method === m}
                        onSelect={() => setMethod(m)}
                        label={SIGNING_METHOD_TEXT[m].label}
                        hint={covered === batch.length ? SIGNING_METHOD_TEXT[m].hint : `${SIGNING_METHOD_TEXT[m].hint} Sirve para ${covered} de ${batch.length}.`}
                      >
                        {m === "AUTOGRAFA" && method === "AUTOGRAFA" ? (
                          <div className="mt-3">
                            <AutographPad onChange={setStroke} onDynamic={setDynamicStroke} />
                          </div>
                        ) : null}
                      </MethodOption>
                    );
                  })}
                </div>
                <div className="mt-6 max-h-32 overflow-y-auto text-sm leading-relaxed text-muted-foreground" tabIndex={0} role="region" aria-label="Texto del consentimiento">
                  {consentText.data?.text ?? "Cargando el consentimiento…"}
                </div>
                <div className="mt-3">
                  <ConsentCheck checked={consent} onChange={setConsent}>
                    Acepto firmar electrónicamente {(targets.length || batch.length) === 1 ? "el documento" : `los ${targets.length || batch.length} documentos`} y que se
                    registren fecha, hora y datos técnicos como evidencia (versión {consentText.data?.version ?? "sin cargar"}).
                  </ConsentCheck>
                </div>
              </DockPanel>
            </>
          ) : null}

          <div
            role="toolbar"
            aria-label="Pasos para firmar"
            className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-foreground p-2 text-background shadow-[0_30px_60px_-20px_rgb(25_25_25/0.6)] max-sm:w-full max-sm:justify-between"
          >
            <DockTab on={panel === null} onClick={() => setPanel(null)} label={`${locked ? batch.length : chosen.length} de ${sheets.length} revisados`}>
              <Files className="size-[18px] md:hidden" strokeWidth={1.6} aria-hidden />
              <span className="tabular-nums">
                {done || signedCount ? signedCount : locked ? batch.length : chosen.length}/{sheets.length}
              </span>
              <span className="hidden md:inline">{done || signedCount ? "Firmados" : "Revisados"}</span>
            </DockTab>
            {done ? null : (
              <>
                <DockTab on={panel === "identidad"} disabled={!locked || running} onClick={() => setPanel(panel === "identidad" ? null : "identidad")} label={verified ? "Identidad verificada" : "Identidad"}>
                  {verified ? <Check className="size-[18px] text-primary" strokeWidth={2.4} aria-hidden /> : <ShieldCheck className="size-[18px]" strokeWidth={1.6} aria-hidden />}
                  <span className="hidden md:inline">Identidad</span>
                </DockTab>
                <DockTab on={panel === "firma"} disabled={!locked || running} onClick={() => setPanel(panel === "firma" ? null : "firma")} label="Firma">
                  <PenLine className="size-[18px]" strokeWidth={1.6} aria-hidden />
                  <span className="hidden md:inline">Firma</span>
                </DockTab>
              </>
            )}
            {done ? (
              <Link href="/inbox" className={cn(dockCta, dockReady)}>
                Volver a la Bandeja
                <span className={cn(dockDot, "bg-foreground text-background")}>
                  <ArrowRight className="size-[17px]" strokeWidth={2} aria-hidden />
                </span>
              </Link>
            ) : (
              <button type="button" onClick={next.go} disabled={next.disabled} className={cn(dockCta, next.ready ? dockReady : "bg-background hover:bg-white")}>
                <span aria-live="polite">{next.text}</span>
                <span className={cn(dockDot, next.ready ? "bg-foreground text-background" : "bg-foreground/10 text-foreground")}>
                  {running ? (
                    <Loader2 className="size-[17px] animate-spin" aria-hidden />
                  ) : canSign ? (
                    <PenLine className="size-[17px]" strokeWidth={1.8} aria-hidden />
                  ) : (
                    <ArrowRight className="size-[17px]" strokeWidth={2} aria-hidden />
                  )}
                </span>
              </button>
            )}
          </div>
        </div>
      ) : null}

      <Reader
        key={reading?.requestId ?? "cerrado"}
        doc={reading}
        reviewed={reading ? Boolean(locked) || stamped.has(reading.requestId) : false}
        onClose={() => setReading(null)}
        onReviewed={(c) => {
          stamp(c.requestId, true);
          setReading(null);
        }}
      />
    </AppShell>
  );
}

const sheetLink =
  "-ml-3 mt-1 inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-[15px] font-medium outline-none transition-colors duration-200 hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-brand-green-ink";
const dockCta =
  "group/cta ml-1 inline-flex h-[52px] min-w-0 items-center gap-3 rounded-full pl-5 pr-1.5 text-left text-[15px] font-semibold leading-tight text-foreground max-sm:gap-2 max-sm:pl-4 max-sm:text-sm outline-none transition-[background-color,transform] duration-300 focus-visible:ring-2 focus-visible:ring-white active:scale-[0.98] disabled:active:scale-100";
const dockReady = "bg-primary hover:bg-[#93cc11]";
const dockDot = "grid size-10 shrink-0 place-items-center rounded-full transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-enabled/cta:group-hover/cta:translate-x-0.5";

function DockTab({ on, disabled, label, onClick, children }: { on: boolean; disabled?: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="relative flex h-[52px] shrink-0 items-center rounded-full px-3 text-[15px] font-medium outline-none transition-colors duration-200 enabled:hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary disabled:text-white/60 md:px-[18px]"
    >
      {on ? <motion.span layoutId="lote-panel" aria-hidden transition={SPRING} className="absolute inset-0 rounded-full bg-white/15" /> : null}
      <span className="relative flex items-center gap-2.5">{children}</span>
    </button>
  );
}

/** Panel sobre la barra. Cerrado sigue montado: ahí viven el código ya pedido y la firma ya trazada. */
function DockPanel({ open, label, children }: { open: boolean; label: string; children: React.ReactNode }) {
  return (
    <motion.section
      aria-label={label}
      hidden={!open}
      initial={false}
      animate={open ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 24, scale: 0.97 }}
      transition={open ? { duration: 0.45, ease: EASE_OUT } : { duration: 0 }}
      className="pointer-events-auto max-h-[calc(100dvh-190px)] w-full max-w-[500px] overflow-y-auto rounded-[28px] bg-background p-6 shadow-[0_40px_80px_-30px_rgb(25_25_25/0.55)] sm:p-7"
    >
      {children}
    </motion.section>
  );
}

/** El documento completo, para leerlo sin salir del lote. */
function Reader({ doc, reviewed, onClose, onReviewed }: { doc: Candidate | null; reviewed: boolean; onClose: () => void; onReviewed: (c: Candidate) => void }) {
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  return (
    <Dialog open={Boolean(doc)} onOpenChange={(open) => (open ? undefined : onClose())}>
      {doc ? (
        <DialogContent showClose={false} className="flex max-h-[calc(100dvh-24px)] max-w-[min(860px,calc(100vw-24px))] flex-col gap-0 overflow-hidden rounded-[28px] border-0 bg-[#dfe4d8] p-0">
          <div className="flex items-center justify-between gap-4 px-5 py-4 sm:px-7">
            <div className="min-w-0">
              <DialogTitle className="truncate text-lg font-medium">{doc.title}</DialogTitle>
              <DialogDescription className="truncate text-sm text-[#3d474e]">{doc.note}</DialogDescription>
            </div>
            <DialogClose aria-label="Cerrar" className="grid size-11 shrink-0 place-items-center rounded-full bg-foreground/[0.07] outline-none transition-colors hover:bg-foreground/[0.12] focus-visible:ring-2 focus-visible:ring-brand-green-ink">
              <X className="size-5" strokeWidth={1.75} aria-hidden />
            </DialogClose>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 sm:px-7">
            <PdfSheet url={documentContentUrl(doc.documentId)} title={doc.title} page={page} max={800} onPdf={(pdf) => setTotal(pdf.numPages)} />
          </div>
          <div className="flex items-center justify-between gap-3 bg-background px-4 py-3 sm:px-7">
            {total > 1 ? <Pager page={page} total={total} onGo={(n) => setPage(Math.min(Math.max(n, 1), total))} /> : <span />}
            {reviewed ? (
              <span className="inline-flex h-[52px] items-center gap-2 text-[15px] font-medium">
                <Check className="size-5 text-brand-green-ink" strokeWidth={2.4} aria-hidden /> Revisado
              </span>
            ) : (
              <button type="button" onClick={() => onReviewed(doc)} className={cn(dockCta, dockReady, "focus-visible:ring-foreground")}>
                Ya lo revisé
                <span className={cn(dockDot, "bg-foreground text-background")}>
                  <Check className="size-[17px]" strokeWidth={2.4} aria-hidden />
                </span>
              </button>
            )}
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
