"use client";

import { useEffect } from "react";
import { useSession } from "@/store/session-store";

const STORAGE_KEY = "prestige.tour.v1";

function tourKey(userId?: string): string {
  return userId ? `${STORAGE_KEY}.${userId}` : STORAGE_KEY;
}

const STEPS = [
  { element: "[data-tour='nav']", popover: { title: "Todo parte de aquí", description: "En la Bandeja llega lo que espera tu firma o tu decisión. En Expedientes están tus documentos y formatos." } },
  { element: "[data-tour='enviar']", popover: { title: "Enviar a firma", description: "Sube un PDF y di quién firma y cómo." } },
  { element: "[data-tour='buscar']", popover: { title: "Buscar o preguntar", description: "Encuentra un documento o una persona, o pregúntale al asistente. También se abre con Ctrl K." } },
  { element: "[data-tour='notify']", popover: { title: "Avisos", description: "Aquí te decimos cuándo te toca firmar y qué pasó con lo que enviaste." } },
];

/** El recorrido señala solo lo que está a la vista: en el teléfono la barra no aparece. */
export async function startPrestigeTour(userId?: string) {
  const [{ driver }] = await Promise.all([
    import("driver.js"),
    import("driver.js/dist/driver.css"),
  ]);
  const steps = STEPS.filter(({ element }) => {
    const el = document.querySelector<HTMLElement>(element);
    return el !== null && el.getClientRects().length > 0;
  });
  if (!steps.length) return;
  const d = driver({
    showProgress: true,
    progressText: "{{current}} de {{total}}",
    animate: true,
    overlayColor: "#191919",
    overlayOpacity: 0.35,
    stagePadding: 6,
    stageRadius: 28,
    popoverOffset: 14,
    popoverClass: "prestige-tour",
    nextBtnText: "Siguiente",
    prevBtnText: "Atrás",
    doneBtnText: "Terminar",
    steps,
    onDestroyed: () => {
      try {
        localStorage.setItem(tourKey(userId), "1");
      } catch {
        /* sin almacenamiento: el recorrido simplemente se repetirá */
      }
    },
  });
  d.drive();
}

/** La primera vez que alguien entra, el recorrido empieza solo. Después se abre desde el panel del asistente. */
export function ProductTour() {
  const { signerId } = useSession();
  useEffect(() => {
    try {
      if (localStorage.getItem(tourKey(signerId))) return;
    } catch {
      return;
    }
    const t = window.setTimeout(() => void startPrestigeTour(signerId), 700);
    return () => window.clearTimeout(t);
  }, [signerId]);
  return null;
}
