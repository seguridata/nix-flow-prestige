"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, CircleCheck, Clock, ShieldCheck } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import { AutographPad } from "@/components/signature/autograph-pad";
import { MultilateralFields } from "@/components/signature/multilateral-fields";
import { EMPTY_MATERIAL, type MultilateralMaterial, isMaterialReady } from "@/libs/multilateral-material";
import {
  ConsentCheck,
  MethodOption,
  SIGNING_METHOD_TEXT,
} from "@/components/signature/signing-parts";
import { planSigning } from "@/libs/signing-plan";
import { METHOD_ICONS } from "@/libs/method-icons";
import { BiometricSignature, PlanTracker, biometricMissing } from "@/components/signature/signing-plan";
import { useSession } from "@/store/session-store";
import { signerBlockedBy } from "@/libs/signing-turn";
import { DocumentViewer } from "@/components/documents/document-viewer";
import { fetchDocument } from "@/services/documents-service";
import { runMultilateralSign } from "@/libs/multilateral-flow";
import { describeRule, remainingAfterSign } from "@/libs/method-rule";
import {
  beginMultilateral,
  fetchConsentText,
  fetchSignatureRequestsForDocument,
  fetchSigningCapabilities,
  signRequest,
} from "@/services/signature-requests-service";
import type { SignatureMethod } from "@/libs/types";
import { IdScanStep, SshStep, VideoStep } from "@/components/signature/ceremony-steps";
import { IdentityCheckStep } from "@/components/signature/identity-steps";
import { SessionChecks } from "@/components/signature/session-checks";
import { internalCeremonyApi } from "@/services/ceremony-service";
import { fetchInbox } from "@/services/inbox-service";
import { internalSigningSessionApi, isSessionGone, sessionSatisfies } from "@/services/signing-session-service";
import { useSigningSession } from "@/hooks/use-signing-session";
import { signerLine } from "@/libs/signer-line";
import { Tag } from "@/components/ui/pill-cta";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/** Tope de documentos que cubre una verificación (el mismo del BFF). */
const SESSION_MAX_DOCUMENTS = 50;

type Step = "revisar" | "firmar" | "listo";

/**
 * TP-16 — ceremonia de firma a pantalla completa (firmante interno). Sin chrome
 * de la app: PDF grande + pasos enfocados. Reutiliza los servicios reales.
 */
export default function CeremoniaFirmaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: documentId } = use(params);
  const { signerId, name } = useSession();
  const reduce = useReducedMotion();

  const [step, setStep] = useState<Step>("revisar");
  const [consent, setConsent] = useState(false);
  const [pickedMethod, setMethod] = useState<SignatureMethod | null>(null);
  const [stroke, setStroke] = useState<Blob | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [material, setMaterial] = useState<MultilateralMaterial>(EMPTY_MATERIAL);
  const [dynamicStroke, setDynamicStroke] = useState<string | null>(null);
  const [sshSignature, setSshSignature] = useState("");
  const [videoChallengeId, setVideoChallengeId] = useState<string | null>(null);

  const doc = useQuery({ queryKey: ["document", documentId], queryFn: () => fetchDocument(documentId) });
  // URL same-origin: el navegador la sirve con su visor nativo, sin blob que revocar.
  const requests = useQuery({
    queryKey: ["signature-requests", documentId],
    queryFn: () => fetchSignatureRequestsForDocument(documentId),
  });
  const consentText = useQuery({ queryKey: ["consent-text"], queryFn: fetchConsentText });
  const caps = useQuery({ queryKey: ["signing-capabilities"], queryFn: fetchSigningCapabilities });

  const requestsData = requests.data;
  const capsData = caps.data;

  const mine = useMemo(() => {
    const isMine = (x: { signerId: string; delegatedTo?: string | null }) =>
      x.signerId === signerId || x.delegatedTo === signerId;
    const request = (requestsData ?? []).find((r) => {
      const s = r.signers.find(isMine);
      return Boolean(s) && s?.status === "PENDIENTE" && ["PENDIENTE", "EN_FIRMA"].includes(r.status);
    });
    const signer = request?.signers.find(isMine);
    if (!request || !signer) return null;
    // Secuencial: `blockedBy` = firmante anterior aún pendiente (o null si me toca).
    return { request, signer, blockedBy: signerBlockedBy(request, signerId) };
  }, [requestsData, signerId]);

  // ADR-009 — sus pasos en orden: solo se ofrecen los métodos del paso actual que hoy se pueden usar.
  const plan = useMemo(
    () =>
      planSigning({
        rule: mine?.signer.methodRule,
        pending: mine?.signer.pendingSteps,
        completed: mine?.signer.completedMethods,
        requestMethods: mine?.request.methods ?? [],
        allowedNow: mine?.signer.allowedMethodsNow ?? mine?.request.allowedMethodsNow,
        configured: new Set((capsData ?? []).filter((c) => c.configured).map((c) => c.method)),
      }),
    [mine, capsData],
  );
  const methods = plan.now;

  const requestId = mine?.request.id;
  const ceremonyApi = useMemo(() => (requestId ? internalCeremonyApi(requestId) : null), [requestId]);
  const ceremony = useQuery({
    queryKey: ["signature-ceremony", requestId],
    queryFn: () => ceremonyApi!.status(),
    enabled: Boolean(ceremonyApi) && !mine?.blockedBy,
  });
  const ceremonyData = ceremony.data;
  const needsOtp = Boolean(ceremonyData && ceremonyData.otpChannel !== "NONE");
  const needsIdScan = Boolean(ceremonyData?.requireIdScan && !ceremonyData.idScan.captured);
  // Validación de INE (Verificamex) y prueba de vida (Veriff): candados por solicitud, aprobados por el proveedor.
  const needsIneValidation = Boolean(ceremonyData?.requireIneValidation && ceremonyData.ineValidation?.status !== "APPROVED");
  const needsLiveness = Boolean(ceremonyData?.requireLiveness && ceremonyData.liveness?.status !== "APPROVED");

  // Sesión de firma: passkey y código UNA vez para este documento y los demás que tengas pendientes (tu turno).
  // Al pasar al siguiente documento la sesión se reutiliza y no se vuelve a pedir nada mientras siga vigente.
  const inbox = useQuery({ queryKey: ["inbox", signerId], queryFn: () => fetchInbox(signerId), enabled: Boolean(requestId) });
  const sessionIds = useMemo(() => {
    if (!requestId) return [];
    const others = (inbox.data ?? [])
      .filter((i) => i.myStatus === "PENDIENTE" && i.myTurn !== false && ["PENDIENTE", "EN_FIRMA"].includes(i.status) && i.signatureRequestId !== requestId)
      .map((i) => i.signatureRequestId);
    return [requestId, ...others].slice(0, SESSION_MAX_DOCUMENTS);
  }, [inbox.data, requestId]);
  const sessionApi = useMemo(() => internalSigningSessionApi(), []);
  const signingSession = useSigningSession({
    api: sessionApi,
    enabled: step === "firmar" && Boolean(requestId) && !mine?.blockedBy && !inbox.isLoading,
    requestIds: sessionIds,
    mustInclude: requestId,
    storageKey: signerId ? `prestige:sesion-firma:${signerId}` : undefined,
  });
  const session = signingSession.session;
  // Firmantes anteriores que aún no firman (orden secuencial): a quién se espera antes de tu turno.
  const waitingFor = useMemo(() => {
    if (!mine?.blockedBy) return [];
    const idx = mine.request.signers.findIndex((s) => s.signerId === signerId || s.delegatedTo === signerId);
    return mine.request.signers.slice(0, Math.max(idx, 0)).filter((s) => s.status === "PENDIENTE");
  }, [mine, signerId]);

  // Con un solo método posible no hay nada que elegir: queda seleccionado.
  const method = pickedMethod && methods.includes(pickedMethod) ? pickedMethod : methods.length === 1 ? (methods[0] ?? null) : null;

  async function submit() {
    if (!mine || mine.blockedBy || !method) return;
    setSubmitting(true);
    // La llave y la contraseña se toman una sola vez y se borran del estado, haya o no error.
    const multilateral = method === "MULTILATERAL" ? material : undefined;
    setMaterial(EMPTY_MATERIAL);
    try {
      const requestId = mine.request.id;
      const signWith = (multilateralPkcs7?: string) =>
        signRequest(
          requestId,
          {
            method,
            consentAccepted: consent,
            signingSessionId: session?.id,
            multilateralPkcs7,
            sshSignature: method === "SSH" ? sshSignature : undefined,
            videoChallengeId: method === "VIDEOFIRMA" ? videoChallengeId ?? undefined : undefined,
          },
          method === "AUTOGRAFA" ? stroke ?? undefined : undefined,
          method === "AUTOGRAFA" ? dynamicStroke : undefined,
        );
      const result = multilateral
        ? // La llave se queda en el navegador: aquí se firma el hash y solo viaja el PKCS#7.
          await runMultilateralSign({ material: multilateral, begin: (cert) => beginMultilateral(requestId, cert, undefined, consent, undefined, session?.id), sign: signWith })
        : await signWith();
      const remaining = remainingAfterSign(result);
      if (remaining.length) {
        // ADR-009 — paso cumplido; falta(n) otro(s) de la regla: se queda en la pantalla con el siguiente método.
        setMethod(null);
        setStroke(null);
        setDynamicStroke(null);
        setSshSignature("");
        setVideoChallengeId(null);
        // Passkey y código siguen valiendo: la sesión de firma cubre todos los pasos.
        toast.success(`Parte firmada. Sigue: ${describeRule(remaining)}.`);
        await requests.refetch();
        return;
      }
      setStep("listo");
      toast.success("Firma aplicada.");
    } catch (e) {
      toast.error((e as Error).message);
      // Sesión vencida o cerrada: se recarga su estado para ofrecer «Verificar de nuevo».
      if (isSessionGone(e)) void signingSession.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  const needsPasskey = Boolean(mine?.request.requirePasskey) || method === "PASSKEY";
  const otpChannel = ceremonyData?.otpChannel ?? "NONE";
  const passkeyOk = !needsPasskey || sessionSatisfies(session, { passkey: true, otpChannel: null });
  const otpOk = !needsOtp || sessionSatisfies(session, { passkey: false, otpChannel });

  const loading = doc.isLoading || requests.isLoading;
  const canSubmit =
    consent &&
    !!method &&
    !submitting &&
    !!ceremonyData &&
    Boolean(session?.live) &&
    passkeyOk &&
    otpOk &&
    !needsIdScan &&
    !needsIneValidation &&
    !needsLiveness &&
    (method !== "AUTOGRAFA" || !!stroke) &&
    (method !== "SSH" || sshSignature.includes("BEGIN SSH SIGNATURE")) &&
    (method !== "VIDEOFIRMA" || Boolean(videoChallengeId)) &&
    (method !== "BIOMETRICA" || !biometricMissing(ceremonyData)) &&
    (method !== "MULTILATERAL" || isMaterialReady(material));
  const missing = !method
    ? "Elige cómo firmar."
    : !ceremonyData
      ? "Cargando los pasos de verificación…"
      : needsIdScan
        ? "Escanea tu INE para continuar."
        : needsIneValidation
          ? "Valida tu INE para continuar."
          : needsLiveness
            ? "Haz la prueba de vida para continuar."
        : !session?.live
          ? "Preparando la verificación…"
          : !otpOk
          ? "Verifica el código para continuar."
          : !passkeyOk
            ? "Verifica tu passkey para continuar."
            : method === "AUTOGRAFA" && !stroke
              ? "Traza tu firma para continuar."
              : method === "SSH" && !sshSignature.includes("BEGIN SSH SIGNATURE")
                ? "Pega tu firma SSH para continuar."
                : method === "VIDEOFIRMA" && !videoChallengeId
                  ? "Graba la videofirma para continuar."
                  : method === "BIOMETRICA" && biometricMissing(ceremonyData)
                    ? biometricMissing(ceremonyData)
                  : method === "MULTILATERAL" && !isMaterialReady(material)
                    ? "Carga tu certificado, tu llave y la contraseña para continuar."
                    : !consent
                      ? "Marca el consentimiento para poder firmar."
                      : null;

  const line = useMemo(() => (mine ? signerLine(mine.request, signerId) : []), [mine, signerId]);
  const pendingSigns = Math.max(1, plan.steps.filter((s) => s.state !== "done").length);
  const stepIndex = step === "revisar" ? 0 : step === "firmar" ? 1 : 2;

  return (
    <main className="flex min-h-dvh flex-col bg-[#f6f6f4]">
      <header className="flex items-center justify-between gap-3 px-4 pt-4 sm:px-6 sm:pt-5">
        <Link
          href="/inbox"
          className="group/back inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-foreground/[0.05] pl-1.5 pr-4 text-sm font-medium transition-colors hover:bg-foreground/[0.09] active:scale-[0.98]"
        >
          <span className="flex size-7 items-center justify-center rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08)] transition-transform duration-300 group-hover/back:-translate-x-0.5">
            <ArrowLeft className="size-3.5" aria-hidden />
          </span>
          Bandeja
        </Link>
        <span className="hidden truncate text-sm text-muted-foreground sm:block">{name}</span>
      </header>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground" role="status">
          Cargando el documento…
        </div>
      ) : !mine && step !== "listo" ? (
        <Notice
          title="No tienes una firma pendiente en este documento"
          body="Puede que ya hayas firmado o que la solicitud se haya cerrado."
          action={
            <Button asChild size="lg" variant="outline">
              <Link href={`/documents/${documentId}`}>Ver el expediente</Link>
            </Button>
          }
        />
      ) : mine?.blockedBy && step !== "listo" ? (
        <Notice
          icon={<Clock className="size-6" aria-hidden />}
          title="Aún no es tu turno de firmar"
          body={
            <>
              Este documento se firma en orden. Falta que firme{" "}
              <span className="font-medium text-foreground">{mine.blockedBy.name ?? mine.blockedBy.signerId}</span>
              {waitingFor.length > 1 ? (
                <>
                  {" "}
                  (y {waitingFor.length - 1} {waitingFor.length - 1 === 1 ? "persona más" : "personas más"} antes que tú)
                </>
              ) : null}
              . Te avisaremos en cuanto puedas firmar.
            </>
          }
          action={
            <Button asChild size="lg" variant="outline">
              <Link href={`/documents/${documentId}`}>Ver el expediente</Link>
            </Button>
          }
        />
      ) : (
        <div className="mx-auto flex w-full max-w-[1500px] flex-1 flex-col px-4 pb-6 pt-4 sm:px-6">
          <motion.div
            initial={reduce ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE_OUT }}
            className="mb-4"
          >
            <h1 className="break-words text-[clamp(1.6rem,3vw,2.25rem)] font-medium leading-[1.1] tracking-[-0.03em]">
              {doc.data?.filename ?? "Documento"}
            </h1>
            <p className="mt-1.5 text-[15px] text-muted-foreground">
              Enviado por {mine?.request.requestedByName ?? "Prestige"}
            </p>
          </motion.div>

          <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-5">
            {/* El documento al centro, como una hoja sobre la mesa */}
            <motion.div
              initial={reduce ? false : { opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.05 }}
              className="min-h-[45vh] overflow-hidden rounded-[1.75rem] bg-foreground/[0.04] sm:min-h-[60vh] p-1.5 sm:p-2 lg:min-h-[calc(100dvh-11rem)]"
            >
              <div className="h-full overflow-hidden rounded-[calc(1.75rem-0.5rem)] bg-background shadow-card">
                <DocumentViewer documentId={documentId} caseId={doc.data?.caseId} filename={doc.data?.filename ?? "Documento"} className="h-full" />
              </div>
            </motion.div>

            {/* Lo que te falta y quién firma */}
            <aside className="flex flex-col gap-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:overflow-y-auto">
            <motion.section
              aria-label="Lo que te falta"
              initial={reduce ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, ease: EASE_OUT, delay: 0.12 }}
              className="rounded-[1.75rem] bg-foreground p-6 text-background shadow-lift"
            >
              <p className="text-sm text-background/60">{step === "listo" ? "Todo listo" : "Te falta"}</p>
              <p className="mt-1 text-[2rem] font-medium leading-none tracking-[-0.03em]">
                {step === "listo" ? "Firmado" : `${pendingSigns} ${pendingSigns === 1 ? "firma" : "firmas"}`}
              </p>
              <ol aria-label="Pasos para firmar" className="mt-5 grid grid-cols-3 gap-1.5">
                {(["Revisar", "Firmar", "Listo"] as const).map((label, i) => {
                  const done = i < stepIndex || step === "listo";
                  const active = i === stepIndex && step !== "listo";
                  return (
                    <li key={label} aria-current={active ? "step" : undefined} className="space-y-2">
                      <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-background/15">
                        <motion.span
                          className={cn("block h-full origin-left rounded-full", done ? "bg-primary" : "bg-background")}
                          initial={reduce ? false : { scaleX: 0 }}
                          animate={{ scaleX: done ? 1 : active ? 0.45 : 0 }}
                          transition={{ duration: 0.7, ease: EASE_OUT, delay: 0.25 + i * 0.08 }}
                        />
                      </span>
                      <span className={cn("block text-xs", active ? "text-background" : "text-background/55")}>
                        {label}
                        {done ? <span className="sr-only"> (completado)</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ol>
              {step === "revisar" ? (
                <div className="mt-6 space-y-4">
                  <p className="text-[15px] leading-relaxed text-background/75">
                    Lee el documento completo. Cuando termines, sigue para elegir cómo firmar.
                  </p>
                  <button
                    type="button"
                    onClick={() => setStep("firmar")}
                    className="group/cta inline-flex h-12 w-full items-center justify-between rounded-full bg-primary pl-5 pr-1.5 text-[15px] font-medium text-foreground transition-transform active:scale-[0.98]"
                  >
                    Ya lo revisé, continuar
                    <span className="flex size-9 items-center justify-center rounded-full bg-foreground text-background transition-transform duration-300 group-hover/cta:translate-x-0.5">
                      <ArrowRight className="size-4" aria-hidden />
                    </span>
                  </button>
                </div>
              ) : null}
            </motion.section>

            {line.length ? (
              <motion.section
                aria-label="Quién firma"
                initial={reduce ? false : { opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55, ease: EASE_OUT, delay: 0.2 }}
                className="rounded-[1.75rem] bg-background p-5 shadow-card"
              >
                <h2 className="text-sm font-medium">Quién firma</h2>
                <ul className="mt-3 space-y-2.5">
                  {line.map((p, i) => (
                    <motion.li
                      key={p.key}
                      initial={reduce ? false : { opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.4, ease: EASE_OUT, delay: 0.3 + i * 0.06 }}
                      className="flex items-center gap-3"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                          p.me ? "bg-primary text-foreground" : p.state === "done" ? "bg-[#eaf5d0] text-brand-green-ink" : "bg-foreground/[0.06] text-muted-foreground",
                        )}
                      >
                        {p.initials}
                      </span>
                      <span className={cn("min-w-0 flex-1 truncate text-sm", p.me && "font-medium")}>{p.name}</span>
                      <Tag tone={p.state === "done" ? "good" : p.state === "now" ? "dark" : p.state === "rejected" ? "bad" : "neutral"}>{p.label}</Tag>
                    </motion.li>
                  ))}
                </ul>
              </motion.section>
            ) : null}

            {step !== "revisar" ? (
            <motion.section
              initial={reduce ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, ease: EASE_OUT }}
              className="rounded-[1.75rem] bg-background p-5 shadow-card sm:p-6"
            >

            {step === "listo" ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  <CircleCheck className="size-6" aria-hidden />
                  <h2 className="text-lg font-semibold">Firma completada</h2>
                </div>
                <p className="text-sm text-muted-foreground">
                  Tu firma quedó registrada en el expediente de evidencia, con fecha y hora.
                </p>
                <div className="flex flex-col gap-2">
                  <Button asChild size="lg">
                    <Link href={`/documents/${documentId}/evidence`}>Ver evidencia</Link>
                  </Button>
                  <Button asChild size="lg" variant="outline">
                    <Link href="/inbox">Volver a la bandeja</Link>
                  </Button>
                </div>
              </div>
            ) : null}

            {step === "firmar" ? (
              <div className="space-y-5">
                <PlanTracker plan={plan} />
                <fieldset>
                  <legend className="mb-3 text-base font-semibold">
                    {methods.length > 1 ? "Elige cómo firmar esta parte" : "Ahora firmas con"}
                  </legend>
                  <div className="space-y-2.5">
                    {methods.map((m) => (
                      <MethodOption
                        key={m}
                        selected={method === m}
                        onSelect={() => {
                          if (m !== "MULTILATERAL") setMaterial(EMPTY_MATERIAL);
                          setMethod(m);
                        }}
                        icon={METHOD_ICONS[m]}
                        {...SIGNING_METHOD_TEXT[m]}
                      >
                        {m === "BIOMETRICA" && method === "BIOMETRICA" && ceremonyApi ? (
                          <BiometricSignature status={ceremonyData} api={ceremonyApi} onChange={() => void ceremony.refetch()} />
                        ) : null}
                        {m === "AUTOGRAFA" && method === "AUTOGRAFA" ? (
                          <div className="mt-3">
                            <AutographPad onChange={setStroke} onDynamic={setDynamicStroke} />
                          </div>
                        ) : null}
                        {m === "SSH" && method === "SSH" && ceremonyData?.ssh ? (
                          <SshStep ssh={ceremonyData.ssh} value={sshSignature} onChange={setSshSignature} />
                        ) : null}
                        {m === "VIDEOFIRMA" && method === "VIDEOFIRMA" && ceremonyApi ? (
                          <VideoStep
                            api={ceremonyApi}
                            available={ceremonyData?.videoAvailable ?? null}
                            verifiedId={videoChallengeId}
                            onVerified={setVideoChallengeId}
                          />
                        ) : null}
                        {m === "MULTILATERAL" && method === "MULTILATERAL" ? (
                          <div className="mt-3">
                            <MultilateralFields value={material} onChange={setMaterial} disabled={submitting} />
                          </div>
                        ) : null}
                      </MethodOption>
                    ))}
                  </div>
                  {methods.length === 0 ? (
                    <p role="alert" className="mt-3 text-sm text-destructive">
                      Ninguna firma está disponible ahora. Avisa a quien envió el documento.
                    </p>
                  ) : null}
                </fieldset>

                {ceremonyApi && ceremonyData?.requireIdScan ? (
                  <IdScanStep
                    capture={(front, back) => ceremonyApi.captureId(front, back)}
                    captured={ceremonyData.idScan.captured}
                    onCaptured={() => void ceremony.refetch()}
                  />
                ) : null}
                {ceremonyApi && ceremonyData?.requireIneValidation ? (
                  <IdentityCheckStep check="ine" view={ceremonyData.ineValidation} api={ceremonyApi} onChange={() => void ceremony.refetch()} />
                ) : null}
                {ceremonyApi && ceremonyData?.requireLiveness ? (
                  <IdentityCheckStep check="liveness" view={ceremonyData.liveness} api={ceremonyApi} onChange={() => void ceremony.refetch()} />
                ) : null}

                {ceremonyData ? (
                  <SessionChecks
                    handle={signingSession}
                    needsPasskey={needsPasskey}
                    passkeyRequired={Boolean(mine?.request.requirePasskey)}
                    otpChannels={needsOtp ? [otpChannel] : []}
                  />
                ) : null}

                {ceremony.isError ? (
                  <p role="alert" className="text-sm text-destructive">
                    No se pudieron cargar los pasos de verificación: {(ceremony.error as Error).message}
                  </p>
                ) : null}


                <div className="space-y-2">
                  <p className="text-sm font-medium">Consentimiento</p>
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed">
                    {consentText.data?.text ?? "Cargando el consentimiento…"}
                  </div>
                  <ConsentCheck checked={consent} onChange={setConsent}>
                    Acepto firmar electrónicamente y que se registren fecha, hora y datos técnicos como evidencia (versión{" "}
                    {consentText.data?.version ?? "—"}).
                  </ConsentCheck>
                </div>

                <div className="space-y-2">
                  <Button size="lg" className="h-14 w-full text-base" disabled={!canSubmit} onClick={submit}>
                    <ShieldCheck />
                    {submitting ? "Firmando…" : method ? `Firmar con ${SIGNING_METHOD_TEXT[method].label}` : "Firmar documento"}
                  </Button>
                  {missing && !submitting ? (
                    <p className="text-center text-sm text-muted-foreground" role="status">
                      {missing}
                    </p>
                  ) : null}
                  <Button variant="ghost" size="lg" className="w-full text-muted-foreground" onClick={() => setStep("revisar")}>
                    Volver a revisar
                  </Button>
                </div>
              </div>
            ) : null}
            </motion.section>
            ) : null}
            <p className="px-2 text-xs leading-relaxed text-muted-foreground">
              Al firmar se guarda tu sello de tiempo y la constancia NOM-151.
            </p>
          </aside>
          </div>
        </div>
      )}
    </main>
  );
}

/** Pantalla centrada para los casos en que no se puede firmar: qué pasa y a dónde ir. */
function Notice({
  icon,
  title,
  body,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  body: React.ReactNode;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-12">
      <section role="status" className="flex max-w-md flex-col items-start gap-3">
        {icon ? (
          <span className="flex items-center justify-center text-foreground [&_svg]:size-10 [&_svg]:stroke-[1.5]">{icon}</span>
        ) : null}
        <h1 className="text-balance text-xl font-semibold leading-tight">{title}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">{body}</p>
        <div className="mt-1">{action}</div>
      </section>
    </div>
  );
}
