"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleCheck, CircleX, ExternalLink, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AutographPad } from "@/components/signature/autograph-pad";
import { IdScanStep } from "@/components/signature/ceremony-steps";
import { SessionChecks } from "@/components/signature/session-checks";
import { ConsentCheck, MethodOption, SIGNING_METHOD_TEXT } from "@/components/signature/signing-parts";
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
import { useSession } from "@/store/session-store";

/**
 * Firmar varios documentos juntos: se revisan, se verifica la identidad UNA vez (INE, código y passkey de la sesión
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
  usable: SignatureMethod[];
  request: SignatureRequest;
}

export default function FirmarVariosPage() {
  const { signerId } = useSession();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [lockedIds, setLockedIds] = useState<string[] | null>(null);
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
      return [{ requestId: request.id, documentId: item.documentId, title: item.documentTitle, usable, request }];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, details.map((d) => d.dataUpdatedAt).join(","), caps.data, signerId]);

  const chosen = selected ?? new Set(candidates.filter((c) => c.usable.length > 0).map((c) => c.requestId));
  const chosenList = candidates.filter((c) => chosen.has(c.requestId));
  const batch = lockedIds ? candidates.filter((c) => lockedIds.includes(c.requestId)) : chosenList;

  // Métodos que sirven para al menos un documento del lote; los que no lo admiten se firman aparte.
  const methods = BATCH_METHODS.filter((m) => batch.some((c) => c.usable.includes(m)));
  const method = pickedMethod ?? (methods.length === 1 ? (methods[0] ?? null) : null);
  const coveredBy = (m: SignatureMethod | null) => (m ? batch.filter((c) => c.usable.includes(m)) : []);

  const sessionApi = useMemo(() => internalSigningSessionApi(), []);
  const signingSession = useSigningSession({
    api: sessionApi,
    enabled: Boolean(lockedIds?.length),
    requestIds: lockedIds ?? [],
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

  function toggle(id: string) {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  async function signAll() {
    if (!method || !session) return;
    setRunning(true);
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

  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/inbox">
            <ArrowLeft /> Bandeja
          </Link>
        </Button>
        <span className="text-sm text-muted-foreground">Prestige · Firmar varios documentos</span>
      </header>

      <section>
        <h1 className="text-2xl font-semibold tracking-tight">Firmar varios documentos juntos</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Revisa los documentos, verifica tu identidad una sola vez y fírmalos con el mismo método. Cada firma queda en el
          expediente de su documento, con la prueba de tu verificación.
        </p>
      </section>

      {inbox.isLoading || loadingDetails ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Cargando tus documentos pendientes…
        </p>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tienes documentos pendientes de firma en tu turno.</p>
      ) : (
        <>
          <section aria-labelledby="docs" className="space-y-2">
            <h2 id="docs" className="text-base font-semibold">
              1. Documentos {lockedIds ? `(${batch.length})` : `(${chosenList.length} de ${candidates.length})`}
            </h2>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {(lockedIds ? batch : candidates).map((c) => {
                const outcome = outcomes[c.requestId];
                const batchable = c.usable.length > 0;
                return (
                  <li key={c.requestId} className="flex items-start gap-3 p-3">
                    {lockedIds ? (
                      outcome?.state === "ok" ? (
                        <CircleCheck className="mt-0.5 size-5 shrink-0 text-[var(--brand-green-deep)]" aria-label="Firmado" />
                      ) : outcome?.state === "error" ? (
                        <CircleX className="mt-0.5 size-5 shrink-0 text-destructive" aria-label="Con error" />
                      ) : (
                        <span className="mt-0.5 size-5 shrink-0" aria-hidden />
                      )
                    ) : (
                      <input
                        type="checkbox"
                        className="mt-1 size-4 shrink-0"
                        aria-label={`Incluir ${c.title}`}
                        checked={chosen.has(c.requestId)}
                        disabled={!batchable}
                        onChange={() => toggle(c.requestId)}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">{c.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {batchable
                          ? `Admite: ${c.usable.map((m) => SIGNING_METHOD_TEXT[m].label).join(", ")}`
                          : "Su tipo de firma se hace en la pantalla del documento"}
                      </p>
                      {outcome ? (
                        <p className={outcome.state === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role="status">
                          {outcome.text}
                        </p>
                      ) : null}
                    </div>
                    <Link
                      href={batchable ? `/documents/${c.documentId}` : `/documents/${c.documentId}/firmar`}
                      target="_blank"
                      className="flex shrink-0 items-center gap-1 text-xs font-medium underline-offset-4 hover:underline"
                    >
                      {batchable ? "Ver" : "Firmar aparte"} <ExternalLink className="size-3" aria-hidden />
                    </Link>
                  </li>
                );
              })}
            </ul>
            {!lockedIds ? (
              <div className="space-y-3 pt-2">
                <ConsentCheck checked={reviewed} onChange={setReviewed}>
                  Revisé el contenido de los {chosenList.length} documentos seleccionados.
                </ConsentCheck>
                <Button
                  size="lg"
                  className="w-full"
                  disabled={!reviewed || chosenList.length === 0}
                  onClick={() => setLockedIds(chosenList.map((c) => c.requestId))}
                >
                  Continuar con {chosenList.length} {chosenList.length === 1 ? "documento" : "documentos"}
                </Button>
              </div>
            ) : signedCount === 0 && !running ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (session) void sessionApi.close(session.id).catch(() => undefined);
                  setLockedIds(null);
                  setReviewed(false);
                }}
              >
                Cambiar la selección
              </Button>
            ) : null}
          </section>

          {lockedIds ? (
            <>
              <section aria-labelledby="verify" className="space-y-3">
                <h2 id="verify" className="text-base font-semibold">
                  2. Verifica tu identidad una vez
                </h2>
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
              </section>

              <section aria-labelledby="method" className="space-y-3">
                <h2 id="method" className="text-base font-semibold">
                  3. Cómo vas a firmar
                </h2>
                <div className="space-y-2.5">
                  {methods.map((m) => {
                    const covered = coveredBy(m).length;
                    return (
                      <MethodOption
                        key={m}
                        selected={method === m}
                        onSelect={() => setMethod(m)}
                        label={SIGNING_METHOD_TEXT[m].label}
                        hint={`${SIGNING_METHOD_TEXT[m].hint} ${covered === batch.length ? "Sirve para todos." : `Sirve para ${covered} de ${batch.length}.`}`}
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
              </section>

              <section className="space-y-2">
                <p className="text-sm font-medium">Consentimiento</p>
                <div className="max-h-40 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed">
                  {consentText.data?.text ?? "Cargando el consentimiento…"}
                </div>
                <ConsentCheck checked={consent} onChange={setConsent}>
                  Acepto firmar electrónicamente {targets.length === 1 ? "el documento" : `los ${targets.length} documentos`} y que se
                  registren fecha, hora y datos técnicos como evidencia (versión {consentText.data?.version ?? "—"}).
                </ConsentCheck>
              </section>

              <div className="space-y-2 pb-8">
                <Button size="lg" className="h-14 w-full text-base" disabled={!canSign} onClick={signAll}>
                  <ShieldCheck />
                  {running
                    ? "Firmando…"
                    : method
                      ? `Firmar ${targets.length} ${targets.length === 1 ? "documento" : "documentos"} con ${SIGNING_METHOD_TEXT[method].label}`
                      : "Firmar documentos"}
                </Button>
                {!running && !canSign ? (
                  <p className="text-center text-sm text-muted-foreground" role="status">
                    {!verified
                      ? "Verifica tu identidad para continuar."
                      : !method
                        ? "Elige cómo firmar."
                        : targets.length === 0
                          ? signedCount > 0
                            ? `Listo: firmaste ${signedCount} ${signedCount === 1 ? "documento" : "documentos"}.`
                            : "Ningún documento del lote admite este tipo de firma."
                          : method === "AUTOGRAFA" && !stroke
                            ? "Traza tu firma para continuar."
                            : "Marca el consentimiento para poder firmar."}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}
        </>
      )}
    </main>
  );
}
