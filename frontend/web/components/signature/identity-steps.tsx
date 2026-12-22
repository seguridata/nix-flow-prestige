"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check, ExternalLink, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CeremonyApi, IdentityCheck, IdentityView } from "@/services/ceremony-service";
import { IdSide } from "@/components/signature/ceremony-steps";

/*
 * Verificaciones de identidad con proveedor (ADR-009: candados por solicitud, no métodos de firma):
 *  - `ine`: validación de la INE con Verificamex (lectura, comparación facial, lista nominal y RENAPO). El firmante toma
 *    aquí el frente, el reverso y una selfie; el BFF las envía y Verificamex responde en la misma llamada.
 *  - `liveness`: prueba de vida con Veriff. En modo api la cámara la abre ESTA pantalla y el BFF envía las tomas: el
 *    navegador nunca habla con el proveedor. En modo hosted se abre su página en otra pestaña.
 * Los enlaces al proveedor se abren con `rel="noopener noreferrer"`: el proveedor no recibe Referer de esta app.
 */

const TITLES: Record<IdentityCheck, string> = { ine: "Tu INE y una selfie", liveness: "Prueba de vida" };
const DONE: Record<IdentityCheck, string> = { ine: "INE validada y rostro comparado", liveness: "Prueba de vida aprobada" };
const POLL_MS = 5_000;
const FRAMES = 3;
const FRAME_GAP_MS = 700;

function statusText(check: IdentityCheck, v: IdentityView | null | undefined): string | null {
  switch (v?.status) {
    case "SUBMITTED":
      return "Recibido. El proveedor lo está revisando; esto se actualiza solo.";
    case "DECLINED":
      return check === "ine"
        ? `La INE no se pudo validar${v.reason ? ` (${v.reason})` : ""}. Avisa al remitente.`
        : "La prueba de vida no se aprobó. Avisa al remitente.";
    case "RESUBMIT":
      return check === "ine"
        ? `No se validó${v.reason ? `: ${v.reason}` : "."} Repite las fotos con buena luz (intento ${v.tries} de 3).`
        : `Hay que repetirla${v.reason ? `: ${v.reason}` : "."}`;
    case "EXPIRED":
      return "La verificación venció. Iníciala de nuevo.";
    case "ERROR":
      return "Hubo un error con el proveedor. Inténtalo de nuevo.";
    default:
      return null;
  }
}

export function IdentityCheckStep({
  check,
  view,
  api,
  onChange,
}: {
  check: IdentityCheck;
  view: IdentityView | null | undefined;
  api: CeremonyApi;
  /** Volver a pedir el estado de la ceremonia (lo usa el sondeo mientras el proveedor decide). */
  onChange: () => void;
}) {
  // Lo que respondió la última acción manda hasta que llegue un estado nuevo del servidor.
  const [local, setLocal] = useState<IdentityView | null>(null);
  const [seenView, setSeenView] = useState(view);
  if (view !== seenView) {
    setSeenView(view);
    setLocal(null);
  }
  // El enlace alojado solo llega al iniciar: se conserva mientras la verificación siga abierta.
  const [link, setLink] = useState<string | null>(null);
  const base = local ?? view ?? null;
  const current = base && base.status === "CREATED" && !base.url && link ? { ...base, url: link } : base;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setCurrent = (v: IdentityView) => {
    setLocal(v);
    setLink(v.url);
  };
  const refresh = useRef(onChange);
  useEffect(() => {
    refresh.current = onChange;
  }, [onChange]);

  // Mientras está abierta (enlace abierto o enviada a revisión), se consulta cada pocos segundos.
  const open = current?.status === "SUBMITTED" || (current?.status === "CREATED" && !current.needsCapture);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => refresh.current(), POLL_MS);
    return () => clearInterval(t);
  }, [open]);

  async function start(restart = false) {
    setBusy(true);
    setError(null);
    try {
      setCurrent(await api.identityStart(check, restart));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (current?.status === "APPROVED") {
    return (
      <section className="rounded-[20px] bg-background p-5 shadow-[inset_0_0_0_1px_#dfe3da]">
        <p className="flex items-center gap-2 text-sm font-medium">
          <Check className="size-4 text-[var(--brand-green-deep)]" strokeWidth={2.5} aria-hidden />
          {DONE[check]}
        </p>
      </section>
    );
  }

  const note = statusText(check, current);
  const needsStart = !current?.status || (current.canRetry && current.status !== "CREATED");
  return (
    <section className="rounded-[20px] bg-background p-5 shadow-[inset_0_0_0_1px_#dfe3da]">
      <p className="text-sm font-medium">{TITLES[check]}</p>
      <div className="mt-2 space-y-3">
        <p className="text-sm text-muted-foreground">
          {check === "ine"
            ? "Fotografía tu INE por ambos lados y tómate una selfie. El proveedor lee la credencial, compara tu cara y la consulta en la Lista Nominal y RENAPO."
            : "Confirmamos con tu cámara que eres una persona presente."}
        </p>
        {note ? <p className="text-sm">{note}</p> : null}

        {current?.needsCapture && check === "ine" ? (
          <IneCapture
            onCaptured={async (front, back, selfie) => {
              setError(null);
              setCurrent(await api.ineCapture(front, back, selfie));
            }}
          />
        ) : null}

        {current?.needsCapture && check === "liveness" ? (
          <LivenessCamera
            onCaptured={async (faces) => {
              setError(null);
              setCurrent(await api.livenessCapture(faces));
            }}
          />
        ) : null}

        {current?.url ? (
          <div className="flex flex-wrap gap-2">
            <Button asChild size="lg">
              <a href={current.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
                <ExternalLink /> {check === "ine" ? "Abrir validación de INE" : "Abrir prueba de vida"}
              </a>
            </Button>
            <Button type="button" variant="outline" size="lg" onClick={onChange}>
              Ya terminé
            </Button>
          </div>
        ) : null}

        {current?.status === "CREATED" && !current.url && !current.needsCapture ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => start(true)}>
            <RotateCcw /> Volver a abrir
          </Button>
        ) : null}

        {needsStart ? (
          <Button type="button" size="lg" className="w-full" disabled={busy} onClick={() => start(false)}>
            {busy ? "Preparando…" : current?.status ? "Intentar de nuevo" : check === "ine" ? "Validar mi INE" : "Hacer la prueba de vida"}
          </Button>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** INE (frente y reverso) y selfie, tomadas con la cámara o elegidas del equipo; se envían juntas. */
function IneCapture({ onCaptured }: { onCaptured: (front: Blob, back: Blob, selfie: Blob) => Promise<void> }) {
  const [front, setFront] = useState<Blob | null>(null);
  const [back, setBack] = useState<Blob | null>(null);
  const [selfie, setSelfie] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (!front || !back || !selfie) return;
    setBusy(true);
    setError(null);
    try {
      await onCaptured(front, back, selfie);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Toma la INE completa, sin reflejos ni dedos encima, y una selfie de frente sin lentes oscuros ni gorra.</p>
      <div className="grid grid-cols-3 gap-3">
        <IdSide label="Frente" value={front} onPick={setFront} />
        <IdSide label="Reverso" value={back} onPick={setBack} />
        <IdSide label="Selfie" value={selfie} onPick={setSelfie} camera="user" alt="Selfie" />
      </div>
      <Button type="button" size="lg" className="w-full" disabled={!front || !back || !selfie || busy} onClick={send}>
        {busy ? "Validando… puede tardar hasta un minuto" : "Validar mi INE"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Cámara frontal: varias tomas seguidas (Veriff recomienda varias de la cara para la prueba de vida). */
function LivenessCamera({ onCaptured }: { onCaptured: (faces: Blob[]) => Promise<void> }) {
  const videoEl = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => stream.current?.getTracks().forEach((t) => t.stop()), []);

  async function openCamera() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Este navegador no puede usar la cámara. Usa Chrome, Edge, Firefox o Safari recientes.");
      return;
    }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 1280, height: 720 }, audio: false });
      stream.current = media;
      if (videoEl.current) {
        videoEl.current.srcObject = media;
        await videoEl.current.play().catch(() => undefined);
      }
      setLive(true);
    } catch (e) {
      setError((e as Error).name === "NotAllowedError" ? "Necesitamos permiso para usar tu cámara." : (e as Error).message);
    }
  }

  async function grab(): Promise<Blob> {
    const v = videoEl.current!;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")!.drawImage(v, 0, 0);
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo tomar la foto"))), "image/jpeg", 0.9));
  }

  async function capture() {
    setBusy(true);
    setError(null);
    try {
      const faces: Blob[] = [];
      for (let i = 0; i < FRAMES; i++) {
        if (i) await new Promise((r) => setTimeout(r, FRAME_GAP_MS));
        faces.push(await grab());
      }
      stream.current?.getTracks().forEach((t) => t.stop());
      setLive(false);
      await onCaptured(faces);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <video ref={videoEl} muted playsInline className={live ? "w-full rounded-md bg-black" : "hidden"} aria-label="Vista de la cámara" />
      {live ? (
        <>
          <p className="text-sm text-muted-foreground">Mira a la cámara con buena luz, sin lentes oscuros ni gorra. Tomaremos {FRAMES} fotos seguidas.</p>
          <Button type="button" size="lg" className="w-full" disabled={busy} onClick={capture}>
            <Camera /> {busy ? "Enviando…" : "Tomar fotos"}
          </Button>
        </>
      ) : (
        <Button type="button" size="lg" className="w-full" disabled={busy} onClick={openCamera}>
          <Camera /> Abrir cámara
        </Button>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
