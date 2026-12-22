"use client";

import { use, useEffect, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Ban, Camera, Pencil, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { HashChip } from "@/components/evidence/hash-chip";
import { AppShell } from "@/components/layout/app-shell";
import { IneSlot, StationButton, StationCta, Stations } from "@/components/onboarding/stations";
import { ReasonDialog } from "@/components/onboarding/reason-dialog";
import { DeleteOnboardingDialog, EditOnboardingDialog, canDeleteOnboarding } from "@/components/onboarding/edit-onboarding-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/libs/motion";
import {
  REVIEW_MODE_TEXT,
  biometricOutcome,
  correctionPhrase,
  enabledReviewMode,
  foldViews,
  hasConsent,
  inReview,
  initials,
  isClosed,
  nextAction,
  onboardingAuditLine,
  onboardingSteps,
  type OnboardingAuditEvent,
  type OnboardingCaseView,
  type OnboardingStep,
} from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { buildOnboardingRejectPayload } from "@/services/payloads";
import { useSession } from "@/store/session-store";

const when = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
const soft =
  "inline-flex min-h-[52px] items-center justify-center gap-2.5 rounded-full bg-foreground/[0.06] px-6 text-[15px] font-semibold outline-none transition-[background-color,transform] duration-200 hover:bg-foreground/[0.11] focus-visible:ring-2 focus-visible:ring-brand-green-ink active:scale-[0.98] [&_svg]:size-[17px]";
const card = "min-w-0 rounded-[28px] bg-background px-5 py-7 shadow-[0_0_0_1px_rgb(25_25_25/0.04),0_32px_64px_-44px_rgb(25_25_25/0.35)] sm:px-9";
const KIND_TEXT: Record<string, string> = { EMPLEADO: "Empleado", PROVEEDOR: "Proveedor", CLIENTE: "Cliente" };

export default function OnboardingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const queryClient = useQueryClient();
  const { roles } = useSession();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [resubmitting, setResubmitting] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [picked, setPicked] = useState<OnboardingStep["id"] | null>(null);
  const router = useRouter();

  // Al salir de la página la cámara no se queda encendida.
  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream]);

  const notice = useQuery({
    queryKey: ["biometric-consent"],
    queryFn: () => apiClient.get<{ version: string; text: string }>("/onboarding/biometric-consent"),
  });
  const query = useQuery({
    queryKey: ["onboarding", id],
    queryFn: () => apiClient.get<OnboardingCaseView>(`/onboarding/${id}`),
  });
  const audit = useQuery({
    queryKey: ["onboarding-audit", id],
    queryFn: () => apiClient.get<OnboardingAuditEvent[]>(`/process-audit?onboardingId=${id}`),
  });

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ["onboarding", id] });
    queryClient.invalidateQueries({ queryKey: ["onboarding-audit", id] });
    queryClient.invalidateQueries({ queryKey: ["onboarding"] });
  }
  const fail = (fallback: string) => (error: unknown) => toast.error(error instanceof Error ? error.message : fallback);

  const acceptConsent = useMutation({
    mutationFn: () => apiClient.post(`/onboarding/${id}/biometric-consent`, { biometricConsent: true }),
    onSuccess: () => {
      toast.success("Consentimiento del titular registrado.");
      setConsentChecked(false);
      invalidate();
    },
    onError: fail("No se pudo registrar el consentimiento"),
  });

  const ine = useMutation({
    mutationFn: (payload: { part: "front" | "back"; file: File }) => {
      const form = new FormData();
      form.append("file", payload.file, payload.file.name);
      form.append("part", payload.part);
      return apiClient.post(`/onboarding/${id}/ine`, form);
    },
    onSuccess: () => {
      toast.success("INE guardada.");
      invalidate();
    },
    onError: fail("No se pudo guardar la INE"),
  });

  const liveness = useMutation({
    mutationFn: (selfie: Blob) => {
      const form = new FormData();
      form.append("file", selfie, "selfie.jpg");
      return apiClient.post(`/onboarding/${id}/liveness`, form);
    },
    onSuccess: () => {
      toast.success("Prueba de vida capturada.");
      stopCamera();
      invalidate();
    },
    onError: fail("No se pudo capturar"),
  });

  const revoking = query.data?.status === "HABILITADO";
  const reject = useMutation({
    mutationFn: (notes: string) => apiClient.post(`/onboarding/${id}/actions/reject`, buildOnboardingRejectPayload({ notes, seenUpdatedAt: query.data?.updatedAt })),
    onSuccess: () => {
      toast.success(revoking ? "Firma revocada. La cuenta quedó deshabilitada." : "Alta rechazada.");
      setRejecting(false);
      invalidate();
    },
    onError: (error) => {
      fail("No se pudo rechazar")(error);
      invalidate();
    },
  });

  const resubmit = useMutation({
    mutationFn: (notes: string) => apiClient.post(`/onboarding/${id}/actions/resubmit`, { notes }),
    onSuccess: () => {
      toast.success("El alta volvió a revisión.");
      setResubmitting(false);
      invalidate();
    },
    onError: fail("No se pudo devolver a revisión"),
  });

  async function startCamera() {
    const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    setStream(media);
    setCameraOn(true);
    if (videoRef.current) videoRef.current.srcObject = media;
  }

  function stopCamera() {
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
    setCameraOn(false);
  }

  function captureFrame() {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (blob) liveness.mutate(blob);
        else toast.error("No se pudo capturar el cuadro");
      },
      "image/jpeg",
      0.85,
    );
  }

  const row = query.data;
  const events = foldViews(audit.data ?? []);

  const back = (
    <Link href="/onboarding" className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink">
      <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden /> Altas de identidad
    </Link>
  );

  if (query.isError) {
    return (
      <AppShell title="Alta de identidad" wide>
        <div className={WRAP}>
          {back}
          <div role="alert" className={cn(card, "mt-4")}>
            <p className="text-xl font-medium tracking-[-0.02em]">No pudimos cargar esta alta.</p>
            <button type="button" className={cn(soft, "mt-5")} onClick={() => query.refetch()}>
              Reintentar
            </button>
          </div>
        </div>
      </AppShell>
    );
  }
  if (!row) {
    return (
      <AppShell title="Alta de identidad" wide>
        <div className={WRAP} aria-busy aria-label="Cargando el alta">
          {back}
          <Skeleton className="mb-9 mt-4 h-[84px] w-96 max-w-full rounded-full" />
          <Skeleton className="h-[470px] rounded-[30px]" />
        </div>
      </AppShell>
    );
  }

  const closed = isClosed(row);
  const consented = hasConsent(row);
  const steps = onboardingSteps(row);
  const next = nextAction(row);
  const outcome = biometricOutcome(row);
  const fixing = !closed && Boolean(row.correctionItems?.length);
  const decided = enabledReviewMode(events);
  const canCapture = !closed && consented;

  const current: OnboardingStep["id"] = row.status === "HABILITADO" ? "enabled" : row.status === "RECHAZADO" ? "review" : (steps.find((s) => s.state === "current")?.id ?? "review");
  const openId = picked ?? current;
  const dark = steps.find((s) => s.id === openId)?.state === "current";
  const lastOf = (action: string) => {
    const at = events.filter((e) => e.action === action).map((e) => e.createdAt).sort().at(-1);
    return at ? day.format(new Date(at)) : undefined;
  };
  const doneAt: Partial<Record<OnboardingStep["id"], string | undefined>> = {
    consent: row.biometricConsentAt ? day.format(new Date(row.biometricConsentAt)) : undefined,
    ine: lastOf("INE_CAPTURED"),
    liveness: lastOf("LIVENESS_CAPTURED"),
    review: lastOf("SIGNER_ENABLED"),
    enabled: lastOf("SIGNER_ENABLED"),
  };
  const dates = Object.fromEntries(steps.filter((s) => s.state === "done" && doneAt[s.id]).map((s) => [s.id, doneAt[s.id]!]));

  const content: Record<OnboardingStep["id"], React.ReactNode> = {
    consent: consented ? (
      <>
        <p>
          El titular aceptó el tratamiento de su INE y su biometría el {when.format(new Date(row.biometricConsentAt!))}
          {row.biometricConsentVersion ? `, versión ${row.biometricConsentVersion}` : ""}.
        </p>
        <p className="mt-3 text-[15px] opacity-75">Sin esta constancia no se guarda la INE ni la captura facial.</p>
      </>
    ) : closed ? (
      <p>Esta alta se cerró sin una constancia de consentimiento registrada en el sistema.</p>
    ) : (
      <>
        <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-[15px] leading-relaxed opacity-90">{notice.data?.text ?? "Cargando el texto del consentimiento…"}</p>
        <label className="my-6 flex cursor-pointer items-start gap-3.5 text-[15px] leading-snug">
          <input type="checkbox" className="size-6 shrink-0 accent-primary" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} />
          <span>El titular acepta por escrito el tratamiento de su biometría y de su INE (versión {notice.data?.version ?? "…"}).</span>
        </label>
        <StationCta dark={dark} disabled={!consentChecked || !notice.data || acceptConsent.isPending} onClick={() => acceptConsent.mutate()}>
          {acceptConsent.isPending ? "Registrando…" : "Registrar consentimiento"}
        </StationCta>
      </>
    ),
    ine: (
      <>
        <p>{row.ineVerified && steps[1]?.state === "done" ? "Frente y reverso guardados y verificados por RH." : steps[1]?.detail}</p>
        <div className="mt-5 grid gap-2">
          <IneSlot label="frente" loaded={row.hasIneFront} dark={dark} locked={closed} disabled={!canCapture || ine.isPending} onPick={(file) => ine.mutate({ part: "front", file })} />
          <IneSlot label="reverso" loaded={row.hasIneBack} dark={dark} locked={closed} disabled={!canCapture || ine.isPending} onPick={(file) => ine.mutate({ part: "back", file })} />
        </div>
        {!consented && !closed ? <p className="mt-4 text-[15px]">Registra el consentimiento para poder cargar la INE.</p> : null}
        <p className="mt-4 text-[13px] leading-snug opacity-75">Cada imagen se guarda cifrada. Solo RH y administración la ven, y cada consulta queda en la historia.</p>
        {row.ineHash ? <HashChip value={row.ineHash} label="la huella de la INE" className="mt-4" /> : null}
      </>
    ),
    liveness: (
      <>
        <p>
          {row.correctionItems?.includes("SELFIE") && !closed ? "RH pidió repetir la selfie. Al capturar otra se vuelve a comparar con la INE." : `${outcome.title}. ${outcome.detail}`}
        </p>
        <video ref={videoRef} autoPlay playsInline muted aria-label="Vista de la cámara" className={cn("mt-5 aspect-[4/3] w-full rounded-[20px] bg-black object-cover", !cameraOn && "hidden")} />
        {closed ? null : (
          <div className="mt-6 flex flex-wrap gap-2.5">
            {cameraOn ? (
              <>
                <StationCta dark={dark} icon={Camera} onClick={captureFrame} disabled={liveness.isPending}>
                  {liveness.isPending ? "Enviando…" : "Capturar"}
                </StationCta>
                <StationButton dark={dark} onClick={stopCamera}>
                  Apagar la cámara
                </StationButton>
              </>
            ) : row.hasSelfie ? (
              <StationButton dark={dark} disabled={!canCapture} onClick={() => startCamera().catch(() => toast.error("No se pudo abrir la cámara."))}>
                <Camera strokeWidth={1.7} aria-hidden /> Capturar otra selfie
              </StationButton>
            ) : (
              <StationCta dark={dark} icon={Camera} disabled={!canCapture} onClick={() => startCamera().catch(() => toast.error("No se pudo abrir la cámara."))}>
                Encender la cámara
              </StationCta>
            )}
          </div>
        )}
        {!consented && !closed ? <p className="mt-4 text-[15px]">Registra el consentimiento para poder usar la cámara.</p> : null}
        {row.livenessHash ? <HashChip value={row.livenessHash} label="la huella de la selfie" className="mt-5" /> : null}
      </>
    ),
    review:
      row.status === "RECHAZADO" ? (
        <>
          <p>{row.reviewedByName ? `${row.reviewedByName} rechazó esta alta.` : "RH rechazó esta alta."} Lo capturado se conserva como evidencia.</p>
          {row.reviewReason ? <Reason label="Motivo" text={row.reviewReason} /> : null}
        </>
      ) : row.status === "HABILITADO" ? (
        decided ? (
          <>
            <p>
              {REVIEW_MODE_TEXT[decided.mode].label}. Decidió {decided.actor}.
            </p>
            <p className="mt-3 text-[15px] opacity-75">{REVIEW_MODE_TEXT[decided.mode].detail}</p>
            {decided.notes ?? row.reviewReason ? <Reason label={decided.notes ? "Motivo de la anulación" : "Nota"} text={(decided.notes ?? row.reviewReason)!} /> : null}
          </>
        ) : (
          <p>RH habilitó la firma de esta persona.</p>
        )
      ) : inReview(row) ? (
        <>
          <p>{row.reviewBlock === "REQUESTER" ? "Tú pediste esta alta. Otra persona de RH o administración la compara y decide." : row.reviewBlock === "SELF" ? "Es tu propia alta. Otra persona de RH o administración la compara y decide." : "Ya está todo. Compara su rostro y su INE en la mesa de control y decide."}</p>
          <Link
            href={`/onboarding/mesa?alta=${row.id}` as Route}
            className={cn("group/m mt-7 flex min-h-[52px] items-center justify-between gap-3 rounded-full pl-6 pr-1.5 text-[15px] font-semibold outline-none transition-[background-color,transform] duration-300 focus-visible:ring-2 focus-visible:ring-offset-2 active:scale-[0.98]", dark ? "bg-primary text-foreground hover:bg-[#93cc11] focus-visible:ring-white focus-visible:ring-offset-foreground" : "bg-foreground text-background hover:bg-[#2b2b2b] focus-visible:ring-brand-green-ink")}
          >
            {row.reviewBlock ? "Ver en la mesa de control" : "Revisar en la mesa de control"}
            <span aria-hidden className={cn("grid size-10 place-items-center rounded-full transition-transform duration-500 group-hover/m:translate-x-0.5", dark ? "bg-foreground text-background" : "bg-primary text-foreground")}>
              <ArrowRight className="size-[18px]" strokeWidth={1.9} />
            </span>
          </Link>
        </>
      ) : (
        <>
          <p>{fixing ? "Vuelve sola a la mesa de control cuando se corrija lo que pidió RH." : "Pasa a la mesa de control cuando estén el consentimiento, la INE y la prueba de vida."}</p>
          {row.reviewBlock ? null : (
            <StationButton dark={dark} className="mt-6" disabled={reject.isPending} onClick={() => setRejecting(true)}>
              Rechazar alta
            </StationButton>
          )}
        </>
      ),
    enabled:
      row.status === "HABILITADO" ? (
        <>
          <p>
            Ya puede firmar documentos{row.enabledSignerId ? " como " : "."}
            {row.enabledSignerId ? <span className="break-all font-mono text-[15px]">{row.enabledSignerId}</span> : null}
          </p>
          <StationButton dark={dark} className="mt-6 text-destructive" disabled={reject.isPending} onClick={() => setRejecting(true)}>
            <Ban strokeWidth={1.7} aria-hidden /> Revocar firma
          </StationButton>
          <p className="mt-4 text-[13px] leading-snug opacity-75">Si ya no debe firmar, revócala: pierde el acceso y su alta se conserva como evidencia.</p>
        </>
      ) : (
        <p>{row.status === "RECHAZADO" ? "No puede firmar con esta alta." : "Cuando la habilites, podrá firmar documentos con su cuenta."}</p>
      ),
  };

  const facts: [string, string][] = [
    ["Correo", row.email],
    ["Usuario", row.username ?? ""],
    ["Tipo", KIND_TEXT[row.kind] ?? row.kind],
    ["CURP", row.curp ?? ""],
    ["RFC", row.rfc ?? ""],
    ["Pidió el alta", row.requestedByName ?? ""],
    ["Se inició", when.format(new Date(row.createdAt))],
  ];

  return (
    <AppShell title={row.fullName} wide>
      <div className={WRAP}>
        {back}
        <motion.header className="mb-9 mt-3 flex flex-wrap items-end justify-between gap-6" initial={{ opacity: 0, y: 22 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT }}>
          <div className="flex min-w-0 items-center gap-4 sm:gap-6">
            <span aria-hidden className="grid size-16 shrink-0 place-items-center rounded-full bg-[#2f7f86] text-2xl font-medium text-white sm:size-[84px] sm:text-3xl">
              {initials(row.fullName)}
            </span>
            <div className="min-w-0">
              <h1 className="text-balance break-words text-[clamp(32px,2.8vw,52px)] font-medium leading-[1.06] tracking-[-0.045em]">{row.fullName}</h1>
              <p className="mt-1.5 text-lg text-muted-foreground">{next.sentence}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {!closed ? (
              <button type="button" className={soft} onClick={() => setEditing(true)}>
                <Pencil strokeWidth={1.7} aria-hidden /> Editar datos
              </button>
            ) : null}
            {canDeleteOnboarding(row, roles) ? (
              <button type="button" className={soft} onClick={() => setDeleting(true)}>
                <Trash2 strokeWidth={1.7} aria-hidden /> Eliminar
              </button>
            ) : null}
          </div>
        </motion.header>

        {fixing ? (
          <section aria-labelledby="corregir" className="mb-5 flex flex-wrap items-center justify-between gap-x-8 gap-y-4 rounded-[28px] bg-[#fbe9e3] px-5 py-6 sm:px-9">
            <div className="min-w-0 flex-1 basis-[380px]">
              <h2 id="corregir" className="text-[22px] font-semibold tracking-[-0.02em]">
                Corrige {correctionPhrase(row.correctionItems)}
              </h2>
              <p className="mt-1.5 text-[17px] leading-snug [overflow-wrap:anywhere]">{row.reviewReason}</p>
              <p className="mt-2 text-sm text-muted-foreground">
                Lo pidió {row.reviewedByName ?? "RH"}
                {row.reviewedAt ? `, ${when.format(new Date(row.reviewedAt))}` : ""}.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {row.correctionItems?.includes("DATOS") ? (
                <button type="button" className={cn(soft, "bg-foreground text-background hover:bg-[#2b2b2b]")} onClick={() => setEditing(true)}>
                  <Pencil strokeWidth={1.7} aria-hidden /> Corregir los datos
                </button>
              ) : null}
              <button type="button" className={soft} onClick={() => setResubmitting(true)}>
                Ya estaba bien
              </button>
            </div>
          </section>
        ) : null}

        <Stations
          steps={steps}
          dates={dates}
          open={openId}
          onOpen={(id) => {
            if (id !== openId && cameraOn) stopCamera();
            setPicked(id);
          }}
        >
          {content[openId]}
        </Stations>

        <div className="mt-5 grid items-start gap-5 lg:grid-cols-2">
          <section aria-labelledby="datos" className={card}>
            <h2 id="datos" className="mb-3 text-[22px] font-semibold tracking-[-0.02em]">
              Sus datos
            </h2>
            <dl className="divide-y divide-[#e3e6e0] border-t border-[#e3e6e0] text-[15px]">
              {facts
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 py-3">
                    <dt className="shrink-0 text-muted-foreground">{k}</dt>
                    <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{v}</dd>
                  </div>
                ))}
            </dl>
          </section>

          <section aria-labelledby="historia" className={card}>
            <h2 id="historia" className="mb-2 text-[22px] font-semibold tracking-[-0.02em]">
              Historia
            </h2>
            {events.length === 0 ? (
              <p className="py-2 text-[15px] text-muted-foreground">{audit.isLoading ? "Cargando la historia…" : audit.isError ? "No pudimos cargar la historia." : "Todavía no hay movimientos."}</p>
            ) : (
              <ol>
                {events.map((e, i) => {
                  const line = onboardingAuditLine(e);
                  return (
                    <li key={`${e.action}-${e.createdAt}-${i}`} className="grid grid-cols-[9px_minmax(0,1fr)] gap-x-4 py-2.5 sm:grid-cols-[9px_minmax(0,1fr)_auto]">
                      <span aria-hidden className="mt-[7px] size-[9px] rounded-full bg-primary" />
                      <div className="min-w-0">
                        <p className={cn("text-[15px] leading-snug", line.human && "font-semibold")}>
                          {line.title}
                          {line.human ? <span className="sr-only"> (decisión de una persona)</span> : null}
                        </p>
                        <p className="break-words text-[13px] text-muted-foreground">
                          {line.actor}
                          {line.detail ? `, ${line.detail}` : ""}
                        </p>
                      </div>
                      <span className="whitespace-nowrap text-[13px] tabular-nums text-muted-foreground max-sm:col-start-2">{when.format(new Date(e.createdAt))}</span>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>
      </div>

      {editing ? <EditOnboardingDialog key={row.updatedAt ?? row.id} row={row} open onOpenChange={setEditing} /> : null}
      <DeleteOnboardingDialog row={row} open={deleting} onOpenChange={setDeleting} onDeleted={() => router.push("/onboarding")} />
      {rejecting ? (
        <ReasonDialog
          open
          onOpenChange={setRejecting}
          title={revoking ? `¿Revocar la firma de ${row.fullName}?` : "¿Rechazar esta alta?"}
          description={
            revoking
              ? `${row.fullName} deja de poder entrar y firmar en Prestige. Lo que ya firmó sigue válido y su alta se conserva como evidencia.`
              : `${row.fullName} no podrá firmar en Prestige con esta alta. El motivo le llega a quien la pidió.`
          }
          confirmLabel={revoking ? "Revocar firma" : "Rechazar alta"}
          destructive
          pending={reject.isPending}
          onConfirm={(notes) => reject.mutate(notes)}
        />
      ) : null}
      {resubmitting ? (
        <ReasonDialog
          open
          onOpenChange={setResubmitting}
          title="Devolver a revisión sin cambios"
          description="Explica por qué lo que pidió RH ya estaba bien. Quien lo pidió recibe tu explicación."
          confirmLabel="Devolver a revisión"
          pending={resubmit.isPending}
          onConfirm={(notes) => resubmit.mutate(notes)}
        />
      ) : null}
    </AppShell>
  );
}

const WRAP = "mx-auto max-w-[1280px] pb-16 min-[106.25rem]:max-w-[1432px]";

function Reason({ label, text }: { label: string; text: string }) {
  return (
    <p className="mt-4 rounded-[18px] bg-background/80 p-4 text-[15px] text-foreground [overflow-wrap:anywhere]">
      <span className="font-semibold">{label}: </span>
      {text}
    </p>
  );
}
