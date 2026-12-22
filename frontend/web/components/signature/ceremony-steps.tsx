"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, Copy, Download, Mail, RotateCcw, Smartphone, Square, Terminal, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { CeremonyApi, OtpSent, VideoChallenge, VideoResult } from "@/services/ceremony-service";
import { cn } from "@/libs/utils";

/*
 * Pasos de verificación antes de firmar (ADR-009: candados por solicitud) y los métodos que necesitan algo del
 * firmante además del clic: código OTP, INE, firma SSH y videofirma. Los usan la firma interna y el portal externo
 * con la misma `CeremonyApi`.
 */

function StepCard({ title, done, children }: { title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <section className="rounded-[20px] bg-background p-5 shadow-[inset_0_0_0_1px_#dfe3da]">
      <p className="flex items-center gap-2 text-sm font-medium">
        {done ? <Check className="size-4 text-[var(--brand-green-deep)]" strokeWidth={2.5} aria-hidden /> : null}
        {title}
        {done ? <span className="sr-only"> (completado)</span> : null}
      </p>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  );
}

function ErrorText({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

/**
 * Código de 6 dígitos: al correo del firmante o de su app autenticadora. Va contra la sesión de firma: se verifica
 * una vez y vale para todos los documentos de la sesión mientras esté vigente.
 */
export function OtpStep({
  channel,
  emailOtpAvailable,
  totpEnrolled,
  verified,
  verifiedNote,
  send: sendCode,
  verify: verifyCode,
}: {
  channel: "EMAIL" | "TOTP";
  emailOtpAvailable: boolean;
  totpEnrolled: boolean | null;
  verified: boolean;
  /** Texto bajo «Código verificado» (p. ej. hasta cuándo vale). */
  verifiedNote?: string;
  send: () => Promise<OtpSent>;
  /** Lanza con el mensaje del servidor si el código no sirve. */
  verify: (code: string, challengeId?: string) => Promise<void>;
}) {
  const [sent, setSent] = useState<OtpSent | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const email = channel === "EMAIL";

  async function send() {
    setBusy(true);
    setError(null);
    try {
      setSent(await sendCode());
      setCode("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      await verifyCode(code, sent?.challengeId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (verified) {
    return (
      <StepCard title="Código verificado" done>
        <p className="text-sm text-muted-foreground">{verifiedNote ?? "Ya no te lo volveremos a pedir en esta sesión de firma."}</p>
      </StepCard>
    );
  }

  if (email && !emailOtpAvailable) {
    return (
      <StepCard title="Código por correo">
        <ErrorText>El envío de códigos por correo no está configurado todavía. Avisa a quien te envió el documento.</ErrorText>
      </StepCard>
    );
  }

  if (!email && totpEnrolled === false) {
    return (
      <StepCard title="Código de tu app autenticadora">
        <p className="text-sm text-muted-foreground">
          Esta firma pide el código de tu app autenticadora y aún no la activas.{" "}
          <a className="font-medium text-foreground underline underline-offset-4" href="/configuracion/seguridad" target="_blank" rel="noreferrer">
            Actívala en «Mi seguridad»
          </a>{" "}
          y vuelve a esta pantalla.
        </p>
      </StepCard>
    );
  }

  const canType = !email || Boolean(sent);
  return (
    <StepCard title={email ? "Código por correo" : "Código de tu app autenticadora"}>
      {email ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            {sent ? (
              <>
                Enviamos un código de 6 dígitos a <span className="font-medium text-foreground">{sent.sentTo}</span>. Vence en 10 minutos.
              </>
            ) : (
              "Te enviaremos un código de 6 dígitos a tu correo."
            )}
          </p>
          <Button type="button" variant={sent ? "outline" : "secondary"} size="lg" className="w-full" disabled={busy} onClick={send}>
            <Mail />
            {sent ? "Enviar otro código" : busy ? "Enviando…" : "Enviarme el código"}
          </Button>
        </div>
      ) : (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Smartphone className="mt-0.5 size-4 shrink-0" aria-hidden />
          Abre tu app autenticadora y escribe el código de 6 dígitos de Prestige.
        </p>
      )}
      {canType ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (code.length === 6) void verify();
          }}
        >
          <Input
            aria-label="Código de 6 dígitos"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            className="h-12 flex-1 text-center font-mono text-lg tracking-[0.4em] tabular-nums"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
          />
          <Button type="submit" size="lg" className="h-12" disabled={busy || code.length !== 6}>
            {busy ? "Verificando…" : "Verificar"}
          </Button>
        </form>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </StepCard>
  );
}

/** Lee una imagen elegida (cámara del celular o archivo) y la reduce a JPEG ≤ 1600 px para no subir fotos de 10 MB. */
async function toJpeg(file: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("La foto debe ser JPG, PNG o WebP");
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), "image/jpeg", 0.88));
}

/** Una foto (lado de la INE o selfie) tomada con la cámara del teléfono o elegida del equipo, reducida a JPEG. */
export function IdSide({
  label,
  value,
  onPick,
  camera = "environment",
  alt,
}: {
  label: string;
  value: Blob | null;
  onPick: (b: Blob | null) => void;
  /** `user` abre la cámara frontal (selfie). */
  camera?: "environment" | "user";
  alt?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (value ? URL.createObjectURL(value) : null), [value]);
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => input.current?.click()}
        className={cn(
          "flex aspect-[1.58] w-full items-center justify-center overflow-hidden rounded-md border border-dashed text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
          value ? "border-border" : "border-foreground/30 text-muted-foreground hover:bg-muted/50",
        )}
      >
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt={alt ?? `INE, ${label}`} className="h-full w-full object-cover" />
        ) : (
          <span className="flex flex-col items-center gap-1">
            <Camera className="size-6" aria-hidden />
            {label}
          </span>
        )}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture={camera}
        className="sr-only"
        aria-label={alt ? `Foto: ${alt}` : `Foto de la INE, ${label}`}
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          setError(null);
          try {
            onPick(await toJpeg(file));
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      />
      {error ? <ErrorText>{error}</ErrorText> : null}
    </div>
  );
}

/** INE frente y reverso. Solo se captura y guarda cifrada como evidencia; todavía no se valida. */
export function IdScanStep({
  capture,
  captured,
  onCaptured,
  note,
}: {
  capture: (front: Blob, back: Blob) => Promise<unknown>;
  captured: boolean;
  onCaptured: () => void;
  /** Aclaración bajo el título (p. ej. que se guarda en cada documento de la sesión). */
  note?: string;
}) {
  const [front, setFront] = useState<Blob | null>(null);
  const [back, setBack] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redo, setRedo] = useState(false);

  async function upload() {
    if (!front || !back) return;
    setBusy(true);
    setError(null);
    try {
      await capture(front, back);
      setRedo(false);
      setFront(null);
      setBack(null);
      onCaptured();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (captured && !redo) {
    return (
      <StepCard title="INE guardada" done>
        <p className="text-sm text-muted-foreground">Quedó cifrada en el expediente como evidencia.</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => setRedo(true)}>
          <RotateCcw /> Tomarla de nuevo
        </Button>
      </StepCard>
    );
  }

  return (
    <StepCard title="Escanea tu INE">
      <p className="text-sm text-muted-foreground">
        Toma una foto del frente y otra del reverso, con buena luz y sin reflejos. {note ?? "Se guarda cifrada como evidencia del expediente."}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <IdSide label="Frente" value={front} onPick={setFront} />
        <IdSide label="Reverso" value={back} onPick={setBack} />
      </div>
      <Button type="button" size="lg" className="w-full" disabled={!front || !back || busy} onClick={upload}>
        {busy ? "Guardando…" : "Guardar INE"}
      </Button>
      {error ? <ErrorText>{error}</ErrorText> : null}
    </StepCard>
  );
}

/** Firma SSH: descargar el mensaje, firmarlo con `ssh-keygen -Y sign` y pegar el `.sig`. */
export function SshStep({
  ssh,
  value,
  onChange,
}: {
  ssh: { namespace: string; message: string };
  value: string;
  onChange: (sig: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const command = `ssh-keygen -Y sign -f ~/.ssh/id_ed25519 -n ${ssh.namespace} prestige-mensaje.txt`;
  function download() {
    const url = URL.createObjectURL(new Blob([ssh.message], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "prestige-mensaje.txt";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="mt-3 space-y-3 text-sm">
      <ol className="list-decimal space-y-2 pl-5 text-muted-foreground">
        <li>
          <Button type="button" variant="outline" size="sm" onClick={download}>
            <Download /> Descargar el mensaje
          </Button>
        </li>
        <li>
          Fírmalo en tu terminal (cambia la ruta si tu llave es otra):
          <div className="mt-1 flex items-start gap-2 rounded-md bg-muted p-2 font-mono text-xs text-foreground">
            <Terminal className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <code className="min-w-0 flex-1 break-all">{command}</code>
            <button
              type="button"
              aria-label="Copiar comando"
              className="shrink-0 rounded p-0.5 hover:bg-background"
              onClick={async () => {
                await navigator.clipboard.writeText(command);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            </button>
          </div>
        </li>
        <li>Pega aquí el contenido de prestige-mensaje.txt.sig:</li>
      </ol>
      <Textarea
        aria-label="Firma SSH (contenido del archivo .sig)"
        placeholder={"-----BEGIN SSH SIGNATURE-----\n…\n-----END SSH SIGNATURE-----"}
        className="min-h-32 font-mono text-xs"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && !value.includes("BEGIN SSH SIGNATURE") ? <ErrorText>Eso no parece una firma SSH (.sig).</ErrorText> : null}
    </div>
  );
}

/**
 * Tope de la grabación. Leer la frase toma ~10 s; 30 s a ~470 kbps son ~1.8 MB, por debajo del límite de 4.5 MB
 * del cuerpo de una función de Vercel por la que pasa la subida.
 */
export const VIDEO_MAX_SECONDS = 30;

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

/** Videofirma fase 1: frase aleatoria leída en cámara, grabada, transcrita y comparada en el servidor. */
export function VideoStep({
  api,
  available,
  verifiedId,
  onVerified,
}: {
  api: CeremonyApi;
  available: boolean | null;
  verifiedId: string | null;
  onVerified: (challengeId: string | null) => void;
}) {
  const [challenge, setChallenge] = useState<VideoChallenge | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VideoResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const videoEl = useRef<HTMLVideoElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(VIDEO_MAX_SECONDS);

  useEffect(
    () => () => {
      if (ticker.current) clearInterval(ticker.current);
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  if (available === false) {
    return <ErrorText>La videofirma no está configurada todavía (falta el servicio de transcripción). Elige otro tipo de firma.</ErrorText>;
  }

  async function start() {
    setError(null);
    setResult(null);
    onVerified(null);
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError("Este navegador no puede grabar video. Usa Chrome, Edge, Firefox o Safari recientes.");
      return;
    }
    try {
      const next = await api.videoBegin();
      setChallenge(next);
      const media = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true });
      stream.current = media;
      if (videoEl.current) {
        videoEl.current.srcObject = media;
        await videoEl.current.play().catch(() => undefined);
      }
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(media, { mimeType: mime, videoBitsPerSecond: 400_000, audioBitsPerSecond: 64_000 });
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = async () => {
        if (ticker.current) clearInterval(ticker.current);
        ticker.current = null;
        media.getTracks().forEach((t) => t.stop());
        if (videoEl.current) videoEl.current.srcObject = null;
        setRecording(false);
        setBusy(true);
        try {
          const res = await api.videoUpload(next.challengeId, new Blob(chunks, { type: mime.split(";")[0] }));
          setResult(res);
          onVerified(res.matched ? next.challengeId : null);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      };
      recorder.current = rec;
      rec.start(1000);
      setRecording(true);
      const startedAt = Date.now();
      setSecondsLeft(VIDEO_MAX_SECONDS);
      ticker.current = setInterval(() => {
        const left = VIDEO_MAX_SECONDS - Math.floor((Date.now() - startedAt) / 1000);
        setSecondsLeft(Math.max(0, left));
        if (left <= 0 && rec.state === "recording") rec.stop();
      }, 250);
    } catch (e) {
      stream.current?.getTracks().forEach((t) => t.stop());
      setError(
        (e as Error).name === "NotAllowedError"
          ? "Necesitamos permiso para usar tu cámara y micrófono."
          : (e as Error).message,
      );
    }
  }

  return (
    <div className="mt-3 space-y-3 text-sm">
      {challenge && (recording || busy || !verifiedId) ? (
        <div className="rounded-md border border-border bg-muted/40 p-3">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Lee en voz alta</p>
          <p className="mt-1 text-lg font-semibold leading-snug">{challenge.phrase}</p>
        </div>
      ) : null}
      <video
        ref={videoEl}
        muted
        playsInline
        className={cn("aspect-[4/3] w-full rounded-md bg-black object-cover", recording ? "block" : "hidden")}
      />
      {verifiedId ? (
        <p className="flex items-center gap-2 font-medium">
          <Check className="size-4 text-[var(--brand-green-deep)]" strokeWidth={2.5} aria-hidden />
          Videofirma lista: la frase coincidió.
        </p>
      ) : null}
      {result && !result.matched ? (
        <ErrorText>
          No reconocimos la frase completa (coincidencia {Math.round(result.score * 100)} %, se pide {Math.round(result.threshold * 100)} %).
          Graba de nuevo, despacio y con buena luz. Escuchamos: «{result.transcript || "nada"}».
        </ErrorText>
      ) : null}
      {recording ? (
        <Button type="button" size="lg" className="w-full" onClick={() => recorder.current?.stop()}>
          <Square /> Terminar grabación ({secondsLeft} s)
        </Button>
      ) : (
        <Button type="button" size="lg" variant={verifiedId ? "outline" : "secondary"} className="w-full" disabled={busy} onClick={start}>
          <Video />
          {busy ? "Revisando el video…" : verifiedId || result ? "Grabar de nuevo" : "Empezar a grabar"}
        </Button>
      )}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </div>
  );
}
