"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SigningSessionApi, SigningSessionStatus } from "@/services/signing-session-service";

/**
 * Sesión de firma en la UI: la reutiliza si ya hay una vigente que cubre el documento (p. ej. al pasar de un
 * documento al siguiente) y si no, abre una para el lote pedido. Passkey y código se verifican contra la sesión, así
 * que no se vuelven a pedir en los siguientes documentos ni en los siguientes pasos de la regla.
 */
export function useSigningSession({
  api,
  enabled,
  requestIds,
  mustInclude,
  storageKey,
}: {
  api: SigningSessionApi | null;
  enabled: boolean;
  /** Lote a cubrir al abrir una sesión nueva (p. ej. todos los pendientes del firmante). */
  requestIds: string[];
  /** Documento que esta pantalla va a firmar: la sesión debe incluirlo. */
  mustInclude?: string;
  /** Dónde recordar la sesión entre pantallas (sessionStorage de la pestaña). */
  storageKey?: string;
}) {
  const [session, setSession] = useState<SigningSessionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const idsKey = requestIds.join(",");
  const lastKey = useRef<string | null>(null);

  const remember = useCallback(
    (s: SigningSessionStatus | null) => {
      setSession(s);
      if (!storageKey || typeof window === "undefined") return;
      if (s) window.sessionStorage.setItem(storageKey, s.id);
      else window.sessionStorage.removeItem(storageKey);
    },
    [storageKey],
  );

  const open = useCallback(async () => {
    if (!api || requestIds.length === 0) return;
    setOpening(true);
    setError(null);
    try {
      const stored = storageKey && typeof window !== "undefined" ? window.sessionStorage.getItem(storageKey) : null;
      if (stored) {
        const prev = await api.status(stored).catch(() => null);
        const covers = (id: string) => prev?.items.some((i) => i.signatureRequestId === id);
        if (prev?.live && (!mustInclude || covers(mustInclude))) {
          remember(prev);
          return;
        }
      }
      try {
        remember(await api.open(requestIds));
      } catch (e) {
        // Si algún documento del lote ya no se puede firmar, se abre al menos para el de esta pantalla.
        if (mustInclude && requestIds.length > 1) remember(await api.open([mustInclude]));
        else throw e;
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOpening(false);
    }
  }, [api, idsKey, mustInclude, storageKey, remember]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled || !api || requestIds.length === 0) return;
    const key = `${idsKey}|${mustInclude ?? ""}`;
    if (lastKey.current === key) return;
    lastKey.current = key;
    void open();
  }, [enabled, api, idsKey, mustInclude, open, requestIds.length]);

  const refresh = useCallback(async () => {
    if (!api || !session) return;
    try {
      setSession(await api.status(session.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api, session]);

  /** Cierra la vigente y abre una nueva para el mismo lote (después de vencer). */
  const reopen = useCallback(async () => {
    if (storageKey && typeof window !== "undefined") window.sessionStorage.removeItem(storageKey);
    await open();
  }, [open, storageKey]);

  const verifyPasskey = useCallback(async () => {
    if (!api || !session) throw new Error("La sesión de firma aún no está lista");
    await api.verifyPasskey(session.id);
    await refresh();
  }, [api, session, refresh]);

  const sendOtp = useCallback(() => {
    if (!api || !session) throw new Error("La sesión de firma aún no está lista");
    return api.sendOtp(session.id);
  }, [api, session]);

  const verifyOtp = useCallback(
    async (code: string, challengeId: string | undefined, channel: "EMAIL" | "TOTP") => {
      if (!api || !session) throw new Error("La sesión de firma aún no está lista");
      await api.verifyOtp(session.id, code, challengeId, session.otp.length > 1 ? channel : undefined);
      await refresh();
    },
    [api, session, refresh],
  );

  return { session, error, opening, refresh, reopen, verifyPasskey, sendOtp, verifyOtp };
}

export type SigningSessionHandle = ReturnType<typeof useSigningSession>;
