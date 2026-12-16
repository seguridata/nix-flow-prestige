"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Dictado por voz con la Web Speech API, priorizando el reconocimiento EN EL EQUIPO (`processLocally`).
 *
 * - Si el navegador tiene (o puede descargar) el paquete de idioma español, el audio no sale de la máquina.
 * - Si solo ofrece el servicio en la nube del navegador (Chrome lo manda a Google), NO se usa hasta que la persona lo
 *   acepte explícitamente una vez (`cloudConsent`). La preferencia se guarda solo en este navegador.
 * - Sin soporte (Firefox, algunos Safari) el botón no se muestra.
 */

type Availability = "available" | "downloadable" | "downloading" | "unavailable";
interface AvailabilityOptions {
  langs: string[];
  processLocally?: boolean;
  quality?: "command" | "dictation" | "conversation";
}
interface RecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<RecognitionResultLike>;
}
interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((e: RecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface RecognitionCtor {
  new (): RecognitionLike;
  available?: (o: AvailabilityOptions) => Promise<Availability>;
  install?: (o: AvailabilityOptions) => Promise<boolean>;
}

const LANGS = ["es-MX", "es-US", "es-ES"];
export const CLOUD_CONSENT_KEY = "prestige.dictado.nube";

function ctor(): RecognitionCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/** Decide cómo dictar: primer idioma disponible en el equipo, o descargable, o solo nube. */
export async function pickMode(R: RecognitionCtor): Promise<{ mode: "local" | "install" | "cloud"; lang: string }> {
  if (!R.available) return { mode: "cloud", lang: LANGS[0]! };
  let downloadable: string | undefined;
  for (const lang of LANGS) {
    try {
      const a = await R.available({ langs: [lang], processLocally: true, quality: "dictation" });
      if (a === "available") return { mode: "local", lang };
      if ((a === "downloadable" || a === "downloading") && !downloadable) downloadable = lang;
    } catch {
      /* etiqueta no soportada: probar la siguiente */
    }
  }
  return downloadable ? { mode: "install", lang: downloadable } : { mode: "cloud", lang: LANGS[0]! };
}

const noopSubscribe = () => () => {};

export type DictationState = "idle" | "preparing" | "listening" | "needs-consent" | "error";

export function useDictation(onText: (text: string, final: boolean) => void) {
  // El soporte no cambia en la vida de la página; en el servidor se pinta sin botón.
  const supported = useSyncExternalStore(noopSubscribe, () => Boolean(ctor()), () => false);
  const [state, setState] = useState<DictationState>("idle");
  const [local, setLocal] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<RecognitionLike | null>(null);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  useEffect(() => () => rec.current?.abort(), []);

  const begin = useCallback((R: RecognitionCtor, lang: string, processLocally: boolean) => {
    const r = new R();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    if ("processLocally" in r || R.available) r.processLocally = processLocally;
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) onTextRef.current(res[0].transcript.trim(), true);
        else interim += res[0].transcript;
      }
      if (interim) onTextRef.current(interim.trim(), false);
    };
    r.onerror = (e) => {
      if (e.error === "aborted" || e.error === "no-speech") return;
      setError(
        e.error === "not-allowed" || e.error === "service-not-allowed"
          ? "El navegador no tiene permiso para usar el micrófono."
          : e.error === "language-not-supported"
            ? "Este navegador no tiene el idioma español para dictar."
            : "No se pudo dictar. Intenta de nuevo.",
      );
      setState("error");
    };
    r.onend = () => {
      rec.current = null;
      setState((s) => (s === "listening" ? "idle" : s));
    };
    rec.current = r;
    setLocal(processLocally);
    setError(null);
    r.start();
    setState("listening");
  }, []);

  const start = useCallback(
    async (opts: { allowCloud?: boolean } = {}) => {
      const R = ctor();
      if (!R || rec.current) return;
      setState("preparing");
      const { mode, lang } = await pickMode(R);
      if (mode === "install") {
        const ok = await R.install?.({ langs: [lang], processLocally: true, quality: "dictation" }).catch(() => false);
        if (ok) return begin(R, lang, true);
      }
      if (mode === "local") return begin(R, lang, true);
      const consent = opts.allowCloud || (typeof localStorage !== "undefined" && localStorage.getItem(CLOUD_CONSENT_KEY) === "1");
      if (!consent) {
        setState("needs-consent");
        return;
      }
      if (opts.allowCloud) localStorage.setItem(CLOUD_CONSENT_KEY, "1");
      begin(R, lang, false);
    },
    [begin],
  );

  const stop = useCallback(() => {
    rec.current?.stop();
    setState("idle");
  }, []);

  const dismiss = useCallback(() => {
    setState("idle");
    setError(null);
  }, []);

  return { supported, state, local, error, start, stop, dismiss };
}
