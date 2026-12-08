"use client";

import { useCallback, useSyncExternalStore } from "react";

export type DriveView = "grid" | "list";

const EVENT = "prestige:view-preference";

/**
 * Vista preferida (cuadrícula o lista) guardada en este navegador. Por omisión, cuadrícula.
 * Se sincroniza entre pestañas y entre componentes de la misma página.
 */
export function useViewPreference(key: string, fallback: DriveView = "grid"): [DriveView, (v: DriveView) => void] {
  const storageKey = `prestige.view.${key}`;
  const subscribe = useCallback((cb: () => void) => {
    window.addEventListener("storage", cb);
    window.addEventListener(EVENT, cb);
    return () => {
      window.removeEventListener("storage", cb);
      window.removeEventListener(EVENT, cb);
    };
  }, []);
  const read = () => {
    try {
      const v = window.localStorage.getItem(storageKey);
      return v === "grid" || v === "list" ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const view = useSyncExternalStore(subscribe, read, () => fallback);
  const set = useCallback(
    (v: DriveView) => {
      try {
        window.localStorage.setItem(storageKey, v);
      } catch {
        // Modo privado o almacenamiento lleno: la vista cambia solo en esta visita.
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [storageKey],
  );
  return [view, set];
}
