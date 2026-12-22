"use client";

import { use, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CircleCheck, CircleX, Clock, FileText, Link2Off, Lock, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { AutographPad } from "@/components/signature/autograph-pad";
import { HowToSign } from "@/components/signature/how-to-sign";
import { BrandHeader, BrandSupport } from "@/components/signature/brand-header";
import { MultilateralFields } from "@/components/signature/multilateral-fields";
import { EMPTY_MATERIAL, type MultilateralMaterial, isMaterialReady } from "@/libs/multilateral-material";
import {
  ConsentCheck,
  MethodOption,
  SIGNING_METHOD_TEXT,
  SigningSteps,
} from "@/components/signature/signing-parts";
import { METHOD_ORDER, planSigning, type SigningPlan } from "@/libs/signing-plan";
import { METHOD_ICONS } from "@/libs/method-icons";
import { BiometricSignature, PlanTracker, biometricMissing } from "@/components/signature/signing-plan";
import { runMultilateralSign } from "@/libs/multilateral-flow";
import { describeRule, remainingAfterSign } from "@/libs/method-rule";
import type { SignatureMethod } from "@/libs/types";
import { IdScanStep, SshStep, VideoStep } from "@/components/signature/ceremony-steps";
import { IdentityCheckStep } from "@/components/signature/identity-steps";
import { SessionChecks } from "@/components/signature/session-checks";
import { useSigningSession, type SigningSessionHandle } from "@/hooks/use-signing-session";
import { isSessionGone, publicSigningSessionApi, sessionSatisfies } from "@/services/signing-session-service";
import { publicCeremonyApi, type CeremonyApi, type CeremonyStatus } from "@/services/ceremony-service";
import {
  acceptPublicConsent,
  beginPublicMultilateral,
  publicDocumentUrl,
  PublicLinkError,
  rejectPublicLink,
  resolvePublicLink,
  signPublicLink,
  type PublicLinkContext,
} from "@/services/public-sign-service";

// react-pdf solo corre en el navegador.
const PublicDocument = dynamic(() => import("@/components/signature/public-document"), { ssr: false });

/** Mensajes en español por código HTTP del portal público. */
function publicErrorMessage(e: Error): string {
  // Los errores de la firma multilateral ya traen su mensaje en español y no son «ya firmaste».
  if (e instanceof PublicLinkError && /^(MULTILATERAL_|INVALID_(CERTIFICATE|SIGNATURE))/.test(e.code ?? "")) return e.message;
  const status = e instanceof PublicLinkError ? e.status : 0;
  if (status === 410) return "Este enlace ya se utilizó o expiró. Solicita uno nuevo al remitente.";
  if (status === 409) return "Ya firmaste esta solicitud, por lo que no puede rechazarse.";
  if (status === 502 || status === 503 || status === 504) {
    return "Servicio no disponible por el momento. Intenta de nuevo en unos minutos.";
  }
  return e.message || "No se pudo completar la operación.";
}

type Method = SignatureMethod;

/** Estado de los pasos de verificación y de los métodos que piden algo más que un clic. */
interface CeremonyState {
  api: CeremonyApi;
  status: CeremonyStatus | undefined;
  error: string | null;
  /** Sesión de firma: passkey y código una vez para todos los pasos de la regla del firmante. */
  session: SigningSessionHandle;
  sshSignature: string;
  setSshSignature: (v: string) => void;
  videoChallengeId: string | null;
  setVideoChallengeId: (v: string | null) => void;
  setDynamicStroke: (v: string | null) => void;
  refetch: () => void;
}
const isMethod = (m: string): m is Method => METHOD_ORDER.includes(m as Method);
const methodsOf = (list?: string[]) => (list ? list.filter(isMethod) : undefined);
const stepsOf = (steps?: string[][]) => (steps ? steps.map((s) => s.filter(isMethod)).filter((s) => s.length) : undefined);

/** Plan del firmante: sus pasos en orden y solo los métodos del paso actual que hoy se pueden usar. */
function planFor(ctx: PublicLinkContext): SigningPlan {
  return planSigning({
    rule: stepsOf(ctx.ruleSteps),
    pending: stepsOf(ctx.pendingSteps),
    completed: methodsOf(ctx.completedMethods),
    requestMethods: methodsOf(ctx.methods.length ? ctx.methods : ["DIGITAL"]),
    allowedNow: methodsOf(ctx.allowedMethodsNow),
  });
}

export default function FirmarPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [step, setStep] = useState<"revisar" | "firmar">("revisar");
  const [consent, setConsent] = useState(false);
  const [pickedMethod, setMethod] = useState<Method | null>(null);
  const [stroke, setStroke] = useState<Blob | null>(null);
  const [material, setMaterial] = useState<MultilateralMaterial>(EMPTY_MATERIAL);
  const [dynamicStroke, setDynamicStroke] = useState<string | null>(null);
  const [sshSignature, setSshSignature] = useState("");
  const [videoChallengeId, setVideoChallengeId] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");

  const link = useQuery({
    queryKey: ["public-link", token],
    queryFn: () => resolvePublicLink(token),
    retry: false,
  });

  const ceremonyApi = useMemo(() => publicCeremonyApi(token), [token]);
  const ceremonyQuery = useQuery({
    queryKey: ["public-ceremony", token],
    queryFn: () => ceremonyApi.status(),
    enabled: link.isSuccess && step === "firmar",
    retry: false,
  });
  const ceremonyData = ceremonyQuery.data;
  const needsOtp = Boolean(ceremonyData && ceremonyData.otpChannel !== "NONE");
  const needsIdScan = Boolean(ceremonyData?.requireIdScan && !ceremonyData.idScan.captured);
  // Validación de INE (Verificamex) y prueba de vida (Veriff): candados por solicitud, aprobados por el proveedor.
  const needsIneValidation = Boolean(ceremonyData?.requireIneValidation && ceremonyData.ineValidation?.status !== "APPROVED");
  const needsLiveness = Boolean(ceremonyData?.requireLiveness && ceremonyData.liveness?.status !== "APPROVED");

  const sessionApi = useMemo(() => publicSigningSessionApi(token), [token]);
  const signingSession = useSigningSession({
    api: sessionApi,
    enabled: link.isSuccess && step === "firmar" && Boolean(link.data?.signatureRequestId),
    requestIds: link.data?.signatureRequestId ? [link.data.signatureRequestId] : [],
    mustInclude: link.data?.signatureRequestId ?? undefined,
    storageKey: `prestige:sesion-firma-enlace:${token}`,
  });
  const session = signingSession.session;
  const plan = link.data ? planFor(link.data) : null;
  const usable = plan?.now ?? [];
  // Con un solo método posible no hay nada que elegir: queda seleccionado.
  const method = pickedMethod && usable.includes(pickedMethod) ? pickedMethod : usable.length === 1 ? (usable[0] ?? null) : null;

  const sign = useMutation({
    mutationFn: async () => {
      // La llave y la contraseña se toman una sola vez y se borran del estado, haya o no error.
      const multilateral = method === "MULTILATERAL" ? material : undefined;
      setMaterial(EMPTY_MATERIAL);
      // Registra la prueba de consentimiento (IP/UA los toma el servidor) antes de firmar.
      await acceptPublicConsent(token);
      const signWith = (multilateralPkcs7?: string) =>
        signPublicLink(
          token,
          {
            method: method!,
            consentAccepted: consent,
            signingSessionId: session?.id,
            multilateralPkcs7,
            sshSignature: method === "SSH" ? sshSignature : undefined,
            videoChallengeId: method === "VIDEOFIRMA" ? videoChallengeId ?? undefined : undefined,
          },
          method === "AUTOGRAFA" ? stroke ?? undefined : undefined,
          method === "AUTOGRAFA" ? dynamicStroke : undefined,
        );
      if (multilateral) {
        // La llave se queda en el navegador: aquí se firma el hash y solo viaja el PKCS#7.
        return runMultilateralSign({ material: multilateral, begin: (cert) => beginPublicMultilateral(token, cert, undefined, undefined, session?.id), sign: signWith });
      }
      return signWith();
    },
    onSuccess: (result) => {
      const remaining = remainingAfterSign(result);
      if (remaining.length) {
        // ADR-009 — paso cumplido; quedan otros de la regla: se recarga el enlace con lo que falta.
        setMethod(null);
        setStroke(null);
        setDynamicStroke(null);
        setSshSignature("");
        setVideoChallengeId(null);
        // Passkey y código siguen valiendo: la sesión de firma cubre todos los pasos.
        toast.success(`Parte firmada. Sigue: ${describeRule(remaining as SignatureMethod[][])}.`);
        void link.refetch();
        return;
      }
      setDone(true);
      toast.success("Firma aplicada.");
    },
    onError: (e: Error) => {
      toast.error(publicErrorMessage(e));
      if (isSessionGone(e)) void signingSession.refresh();
    },
  });

  const reject = useMutation({
    mutationFn: () => rejectPublicLink(token, reason),
    onSuccess: () => {
      setRejectOpen(false);
      setRejected(true);
    },
    onError: (e: Error) => toast.error(publicErrorMessage(e)),
  });

  const needsPasskey = Boolean(link.data?.requirePasskey) || method === "PASSKEY";
  const passkeySatisfied = !needsPasskey || sessionSatisfies(session, { passkey: true, otpChannel: null });
  const otpSatisfied = !needsOtp || sessionSatisfies(session, { passkey: false, otpChannel: ceremonyData?.otpChannel });

  const requestStatus = link.data?.status ?? null;
  const signedAlready = link.data?.myStatus === "FIRMADO";
  const rejectedAlready = link.data?.myStatus === "RECHAZADO";

  let body: React.ReactNode;
  let stepIndex: 0 | 1 | 2 = step === "revisar" ? 0 : 1;

  if (rejected || done) {
    // El enlace ya se cerró: el resultado se queda en pantalla aunque una recarga del enlace responda 410.
    stepIndex = 2;
    body = done ? <SignedOutcome /> : <RejectedOutcome />;
  } else if (link.isLoading) {
    body = (
      <p className="text-sm text-muted-foreground" role="status">
        Validando el enlace…
      </p>
    );
  } else if (link.isError) {
    const status = link.error instanceof PublicLinkError ? link.error.status : 0;
    if (status === 410 && link.error instanceof PublicLinkError && link.error.code === "LINK_USED") {
      body = (
        <Outcome
          icon={<Lock className="size-6" aria-hidden />}
          title="Este enlace ya se cerró"
          body="Ya se usó para firmar o rechazar el documento, por eso no vuelve a abrirse."
          next="Si ya firmaste, no tienes que hacer nada más."
        />
      );
    } else if (status === 410) {
      body = (
        <Outcome
          icon={<Clock className="size-6" aria-hidden />}
          title="Este enlace venció"
          body="Llegó a su fecha límite sin que se firmara el documento."
          next="Pide al remitente que te envíe un enlace nuevo."
        />
      );
    } else if (status === 404) {
      body = (
        <Outcome
          icon={<Link2Off className="size-6" aria-hidden />}
          title="No encontramos este enlace"
          body="Puede que esté incompleto o que se haya copiado mal."
          next="Abre de nuevo el enlace desde el correo original o pide uno nuevo al remitente."
        />
      );
    } else if (status >= 500 || status === 0) {
      body = (
        <Outcome
          icon={<WifiOff className="size-6" aria-hidden />}
          title="No pudimos cargar el documento"
          body="Hubo un problema de conexión o el servicio no está disponible por el momento."
          next="Tu enlace sigue vigente. Intenta de nuevo en unos minutos."
          action={
            <Button size="lg" className="w-full sm:w-auto" onClick={() => link.refetch()}>
              Reintentar
            </Button>
          }
        />
      );
    } else {
      body = (
        <Outcome
          icon={<CircleX className="size-6" aria-hidden />}
          title="Este enlace no es válido"
          body={(link.error as Error).message}
          next="Pide al remitente que te envíe un enlace nuevo."
        />
      );
    }
    stepIndex = 0;
  } else if (rejectedAlready) {
    stepIndex = 2;
    body = <RejectedOutcome />;
  } else if (signedAlready) {
    stepIndex = 2;
    body = <SignedOutcome />;
  } else if (requestStatus === "EXPIRADA" || requestStatus === "CANCELADA" || requestStatus === "RECHAZADA") {
    const text = {
      EXPIRADA: { title: "Esta solicitud venció", body: "Llegó a su fecha límite sin completarse." },
      CANCELADA: { title: "El remitente canceló esta solicitud", body: "Ya no es necesario que firmes." },
      RECHAZADA: { title: "Esta solicitud fue rechazada", body: "Otra persona rechazó el documento, por eso ya no se puede firmar." },
    }[requestStatus];
    stepIndex = 0;
    body = (
      <Outcome
        icon={<CircleX className="size-6" aria-hidden />}
        title={text.title}
        body={text.body}
        next="Si aún necesitas firmarlo, pide al remitente que envíe una solicitud nueva."
      />
    );
  } else {
    const ctx = link.data!;
    const materialReady = method !== "MULTILATERAL" || isMaterialReady(material);
    const ceremonyMissing = !ceremonyData
      ? "Cargando los pasos de verificación…"
      : needsIdScan
        ? "Escanea tu INE para continuar."
        : needsIneValidation
          ? "Valida tu INE para continuar."
          : needsLiveness
            ? "Haz la prueba de vida para continuar."
        : !session?.live && (needsOtp || needsPasskey)
          ? "Preparando la verificación…"
          : !otpSatisfied
          ? "Verifica el código para continuar."
          : method === "SSH" && !sshSignature.includes("BEGIN SSH SIGNATURE")
            ? "Pega tu firma SSH para continuar."
            : method === "VIDEOFIRMA" && !videoChallengeId
              ? "Graba la videofirma para continuar."
              : method === "BIOMETRICA"
                ? biometricMissing(ceremonyData)
                : null;
    const canSubmit =
      consent &&
      !!method &&
      (method !== "AUTOGRAFA" || !!stroke) &&
      passkeySatisfied &&
      materialReady &&
      !ceremonyMissing &&
      !sign.isPending;
    const ceremony: CeremonyState = {
      api: ceremonyApi,
      status: ceremonyData,
      error: ceremonyQuery.isError ? publicErrorMessage(ceremonyQuery.error as Error) : null,
      session: signingSession,
      sshSignature,
      setSshSignature,
      videoChallengeId,
      setVideoChallengeId,
      setDynamicStroke,
      refetch: () => void ceremonyQuery.refetch(),
    };
    body =
      step === "revisar" ? (
        <ReviewStep ctx={ctx} plan={plan!} documentUrl={publicDocumentUrl(token)} onContinue={() => setStep("firmar")} onReject={() => setRejectOpen(true)} />
      ) : (
        <SignStep
          ctx={ctx}
          usable={usable}
          plan={plan!}
          consent={consent}
          setConsent={setConsent}
          method={method}
          setMethod={setMethod}
          setStroke={setStroke}
          hasStroke={!!stroke}
          material={material}
          setMaterial={setMaterial}
          materialReady={materialReady}
          needsPasskey={needsPasskey}
          passkeyVerified={passkeySatisfied}
          canSubmit={canSubmit}
          ceremony={ceremony}
          ceremonyMissing={method ? ceremonyMissing : null}
          pending={sign.isPending}
          onSubmit={() => sign.mutate()}
          onBack={() => setStep("revisar")}
          onReject={() => setRejectOpen(true)}
        />
      );
  }

  const showSteps = done || rejected || (!link.isLoading && !link.isError);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pb-10 pt-5">
      <BrandHeader branding={link.data?.branding} />

      {showSteps ? <SigningSteps current={stepIndex} className="mb-6" /> : null}

      {body}

      <BrandSupport branding={link.data?.branding} />

      <Dialog open={rejectOpen} onOpenChange={(o) => !reject.isPending && setRejectOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Rechazar este documento?</DialogTitle>
            <DialogDescription>
              Esta acción es definitiva: se notificará al remitente y el enlace dejará de funcionar.
            </DialogDescription>
          </DialogHeader>
          <Field label="Motivo" optional htmlFor="reject-reason" hint={`${reason.length}/500`}>
            <Textarea
              id="reject-reason"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" size="lg" disabled={reject.isPending} onClick={() => setRejectOpen(false)}>
              Mejor no, volver
            </Button>
            <Button variant="destructive" size="lg" disabled={reject.isPending} onClick={() => reject.mutate()}>
              {reject.isPending ? "Rechazando…" : "Rechazar documento"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}

/** Pantalla terminal: qué pasó, por qué y qué sigue (o que no hay nada más que hacer). */
function Outcome({
  icon,
  title,
  body,
  next,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  next: string;
  action?: React.ReactNode;
}) {
  return (
    <section role="status" className="space-y-4">
      <span className="flex items-center justify-center text-foreground [&_svg]:size-10 [&_svg]:stroke-[1.5]">
        {icon}
      </span>
      <h1 className="text-balance text-2xl font-semibold leading-tight tracking-tight">{title}</h1>
      <p className="text-base leading-relaxed text-muted-foreground">{body}</p>
      <p className="rounded-lg bg-muted/60 p-4 text-sm leading-relaxed">{next}</p>
      {action}
    </section>
  );
}

function SignedOutcome() {
  return (
    <Outcome
      icon={<CircleCheck className="size-6" aria-hidden />}
      title="Listo, ya firmaste"
      body="Tu firma quedó registrada con fecha y hora. Este enlace ya se cerró y no vuelve a abrirse."
      next="No tienes que hacer nada más. Puedes cerrar esta ventana."
    />
  );
}

function RejectedOutcome() {
  return (
    <Outcome
      icon={<CircleX className="size-6" aria-hidden />}
      title="Rechazaste este documento"
      body="Se avisó al remitente. Este enlace ya se cerró y no vuelve a abrirse."
      next="No tienes que hacer nada más. Puedes cerrar esta ventana."
    />
  );
}

function ReviewStep({
  ctx,
  plan,
  documentUrl,
  onContinue,
  onReject,
}: {
  ctx: PublicLinkContext;
  plan: SigningPlan;
  documentUrl: string;
  onContinue: () => void;
  onReject: () => void;
}) {
  const expires = ctx.expiresAt
    ? new Date(ctx.expiresAt).toLocaleDateString("es-MX", { day: "numeric", month: "long" })
    : null;

  return (
    <div className="space-y-6">
      <section>
        <h1 className="text-balance text-2xl font-semibold leading-tight tracking-tight">
          {ctx.requestedByName ? `${ctx.requestedByName} te pidió firmar` : "Te pidieron firmar un documento"}
        </h1>
        <p className="mt-2 text-base text-muted-foreground">Lee el documento, revisa cómo vas a firmar y continúa.</p>
      </section>

      <section className="rounded-lg border border-border p-4">
        <div className="flex items-start gap-3">
          <span className="flex shrink-0 items-center justify-center text-muted-foreground">
            <FileText className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="break-words text-base font-medium">{ctx.documentTitle ?? "Documento por firmar"}</p>
            {ctx.signerName ? <p className="mt-0.5 text-sm text-muted-foreground">Firmas como {ctx.signerName}</p> : null}
          </div>
        </div>
        <p className="mt-4 border-t border-border pt-3 text-sm leading-relaxed text-muted-foreground">
          El documento original quedó congelado: tu firma se registra sobre su huella y cualquier cambio posterior se
          detecta.
        </p>
      </section>

      <PublicDocument url={documentUrl} title={ctx.documentTitle ?? "Documento por firmar"} />

      <HowToSign plan={plan} ctx={ctx} />

      <div className="space-y-3">
        <Button size="lg" className="h-14 w-full text-base" onClick={onContinue}>
          Continuar a firmar
        </Button>
        <Button type="button" variant="ghost" size="lg" className="h-12 w-full text-muted-foreground" onClick={onReject}>
          Rechazar este documento
        </Button>
      </div>

      <p className="text-center text-sm text-muted-foreground">
        Este enlace es solo para ti y se cierra al firmar{expires ? `. Vence el ${expires}` : ""}.
      </p>
    </div>
  );
}

function SignStep({
  ctx,
  usable,
  plan,
  consent,
  setConsent,
  method,
  setMethod,
  setStroke,
  hasStroke,
  material,
  setMaterial,
  materialReady,
  needsPasskey,
  passkeyVerified,
  canSubmit,
  ceremony,
  ceremonyMissing,
  pending,
  onSubmit,
  onBack,
  onReject,
}: {
  ctx: PublicLinkContext;
  usable: Method[];
  plan: SigningPlan;
  consent: boolean;
  setConsent: (v: boolean) => void;
  method: Method | null;
  setMethod: (m: Method) => void;
  setStroke: (b: Blob | null) => void;
  hasStroke: boolean;
  material: MultilateralMaterial;
  setMaterial: (m: MultilateralMaterial) => void;
  materialReady: boolean;
  needsPasskey: boolean;
  passkeyVerified: boolean;
  canSubmit: boolean;
  ceremony: CeremonyState;
  ceremonyMissing: string | null;
  pending: boolean;
  onSubmit: () => void;
  onBack: () => void;
  onReject: () => void;
}) {
  // Lo que falta para poder firmar, dicho en una frase (el botón solo está apagado por esto).
  const status = ceremony.status;
  const missing = !method
    ? "Elige cómo firmar."
    : ceremonyMissing
      ? ceremonyMissing
      : needsPasskey && !passkeyVerified
      ? "Verifica tu passkey para continuar."
      : method === "AUTOGRAFA" && !hasStroke
        ? "Dibuja tu firma para continuar."
        : !materialReady
          ? "Carga tu certificado, tu llave y la contraseña para continuar."
          : !consent
            ? "Marca el consentimiento para poder firmar."
            : null;

  return (
    <div className="space-y-6">
      <section>
        <h1 className="text-balance text-2xl font-semibold leading-tight tracking-tight">Firma el documento</h1>
        <p className="mt-2 break-words text-base text-muted-foreground">{ctx.documentTitle ?? "Documento por firmar"}</p>
      </section>

      <PlanTracker plan={plan} />

      <fieldset>
        <legend className="mb-3 text-base font-semibold">
          {usable.length > 1 ? "Elige cómo firmar esta parte" : "Ahora firmas con"}
        </legend>
        <div className="space-y-2.5">
          {usable.map((m) => (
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
              {m === "BIOMETRICA" && method === "BIOMETRICA" ? (
                <BiometricSignature status={status} api={ceremony.api} onChange={ceremony.refetch} />
              ) : null}
              {m === "AUTOGRAFA" && method === "AUTOGRAFA" ? (
                <div className="mt-3">
                  <AutographPad onChange={setStroke} onDynamic={ceremony.setDynamicStroke} />
                </div>
              ) : null}
              {m === "SSH" && method === "SSH" && status?.ssh ? (
                <SshStep ssh={status.ssh} value={ceremony.sshSignature} onChange={ceremony.setSshSignature} />
              ) : null}
              {m === "VIDEOFIRMA" && method === "VIDEOFIRMA" ? (
                <VideoStep
                  api={ceremony.api}
                  available={status?.videoAvailable ?? null}
                  verifiedId={ceremony.videoChallengeId}
                  onVerified={ceremony.setVideoChallengeId}
                />
              ) : null}
              {m === "MULTILATERAL" && method === "MULTILATERAL" ? (
                <div className="mt-3">
                  <MultilateralFields value={material} onChange={setMaterial} disabled={pending} />
                </div>
              ) : null}
            </MethodOption>
          ))}
        </div>
        {usable.length === 0 ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            Ninguna firma está disponible ahora para este documento. Avisa al remitente.
          </p>
        ) : null}
      </fieldset>

      {status?.requireIdScan ? (
        <IdScanStep capture={(front, back) => ceremony.api.captureId(front, back)} captured={status.idScan.captured} onCaptured={ceremony.refetch} />
      ) : null}
      {status?.requireIneValidation ? (
        <IdentityCheckStep check="ine" view={status.ineValidation} api={ceremony.api} onChange={ceremony.refetch} />
      ) : null}
      {status?.requireLiveness ? (
        <IdentityCheckStep check="liveness" view={status.liveness} api={ceremony.api} onChange={ceremony.refetch} />
      ) : null}


      {ceremony.error ? (
        <p role="alert" className="text-sm text-destructive">
          No se pudieron cargar los pasos de verificación: {ceremony.error}
        </p>
      ) : null}

      {status ? (
        <SessionChecks
          handle={ceremony.session}
          needsPasskey={needsPasskey}
          passkeyRequired={Boolean(ctx.requirePasskey)}
          otpChannels={status.otpChannel !== "NONE" ? [status.otpChannel] : []}
        />
      ) : null}

      <ConsentCheck checked={consent} onChange={setConsent}>
        Acepto firmar electrónicamente este documento y que se registren la fecha, la hora y los datos técnicos de mi
        firma como evidencia.
      </ConsentCheck>

      <div className="space-y-3">
        <Button size="lg" className="h-14 w-full text-base" disabled={!canSubmit} onClick={onSubmit}>
          {pending ? "Firmando…" : method ? `Firmar con ${SIGNING_METHOD_TEXT[method].label}` : "Firmar documento"}
        </Button>
        {missing && !pending ? (
          <p className="text-center text-sm text-muted-foreground" role="status">
            {missing}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="lg" className="h-12 flex-1" disabled={pending} onClick={onBack}>
            Volver
          </Button>
          <Button type="button" variant="ghost" size="lg" className="h-12 flex-1 text-muted-foreground" disabled={pending} onClick={onReject}>
            Rechazar
          </Button>
        </div>
      </div>
    </div>
  );
}
