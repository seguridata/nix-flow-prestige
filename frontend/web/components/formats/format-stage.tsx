"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import type { FormatSummary } from "@/services/formats-service";

/** Cuántas hojas se ven a cada lado de la elegida. */
const SIDE = 2;

const NARROW = "(max-width: 639px)";
const hasMatchMedia = () => typeof window !== "undefined" && typeof window.matchMedia === "function";
function subscribeNarrow(cb: () => void) {
  if (!hasMatchMedia()) return () => {};
  const mq = window.matchMedia(NARROW);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
/** En celular las hojas se abren menos para que la del centro quepa completa. */
function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, () => hasMatchMedia() && window.matchMedia(NARROW).matches, () => false);
}

/** Posición de cada hoja según su distancia a la del centro: se abren en abanico y se hunden hacia atrás. */
function placement(offset: number, narrow: boolean) {
  const d = Math.abs(offset);
  const spread = narrow ? 120 : 168;
  return {
    x: offset * spread - Math.sign(offset) * (d > 1 ? (narrow ? 30 : 6) : 0),
    y: d === 0 ? 0 : 22 + (d - 1) * 8,
    rotate: offset * 5.5,
    scale: d === 0 ? 1.02 : 1 - d * 0.07,
    zIndex: 10 - d,
  };
}

/**
 * Escenario de Formatos: las hojas en abanico sobre fondo carbón; la del centro es la que se va a llenar. Se recorre con
 * las flechas, con ← y → cuando el escenario tiene el foco, tocando una hoja lateral o con las pestañas de abajo.
 */
export function FormatStage({ formats, index, onIndex }: { formats: FormatSummary[]; index: number; onIndex: (i: number) => void }) {
  const reduce = useReducedMotion();
  const narrow = useNarrow();
  const tabs = useRef<HTMLDivElement>(null);
  const count = formats.length;
  const go = (i: number) => onIndex((i + count) % count);

  // La pestaña activa siempre a la vista, sin mover la página.
  useEffect(() => {
    const el = tabs.current?.querySelector<HTMLElement>(`[data-tab="${index}"]`);
    if (el && tabs.current && typeof tabs.current.scrollTo === "function") tabs.current.scrollTo({ left: el.offsetLeft - tabs.current.clientWidth / 2 + el.clientWidth / 2, behavior: reduce ? "auto" : "smooth" });
  }, [index, reduce]);

  const visible = formats
    .map((f, i) => ({ f, i, offset: i - index }))
    .filter(({ offset }) => Math.abs(offset) <= SIDE);

  return (
    <section
      aria-roledescription="carrusel"
      aria-label="Formatos"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          go(index + 1);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          go(index - 1);
        }
      }}
      className="relative h-[400px] overflow-hidden rounded-[2rem] bg-[#191919] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-[470px]"
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_70%_at_50%_35%,rgb(132_189_0/0.18),transparent_70%)]" />

      <div className="absolute inset-x-0 top-6 h-[300px] sm:top-8 sm:h-[340px]">
        {visible.map(({ f, i, offset }) => {
          const p = placement(offset, narrow);
          const active = offset === 0;
          return (
            <motion.button
              key={f.id}
              type="button"
              tabIndex={-1}
              aria-hidden={!active}
              aria-label={active ? undefined : `Ver ${f.name}`}
              onClick={() => !active && go(i)}
              initial={reduce ? false : { opacity: 0, y: 60, rotate: p.rotate, x: p.x, scale: p.scale }}
              animate={{ opacity: 1, ...p }}
              transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 170, damping: 24, mass: 0.9 }}
              whileHover={active || reduce ? undefined : { y: p.y - 10 }}
              style={{ zIndex: p.zIndex }}
              className={cn(
                "absolute left-1/2 top-0 h-[280px] w-[210px] -ml-[105px] rounded-[14px] bg-white p-5 text-left shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_24px_50px_-30px_rgb(0_0_0/0.6)] sm:h-[330px] sm:w-[250px] sm:-ml-[125px] sm:p-6",
                active ? "cursor-default shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_40px_80px_-30px_rgb(0_0_0/0.7)]" : "cursor-pointer",
                Math.abs(offset) > 1 && "hidden sm:block",
              )}
            >
              <Sheet format={f} dim={!active} />
            </motion.button>
          );
        })}
      </div>

      <button
        type="button"
        aria-label="Formato anterior"
        onClick={() => go(index - 1)}
        disabled={count < 2}
        className="absolute left-4 top-1/2 z-20 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white transition-[background-color,transform] duration-300 hover:bg-white/20 active:scale-95 disabled:opacity-30 sm:left-7 sm:size-12"
      >
        <ChevronLeft className="size-5" aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Formato siguiente"
        onClick={() => go(index + 1)}
        disabled={count < 2}
        className="absolute right-4 top-1/2 z-20 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white transition-[background-color,transform] duration-300 hover:bg-white/20 active:scale-95 disabled:opacity-30 sm:right-7 sm:size-12"
      >
        <ChevronRight className="size-5" aria-hidden />
      </button>

      <div className="absolute inset-x-0 bottom-5 z-20 flex justify-center px-4">
        <div ref={tabs} role="tablist" aria-label="Elegir formato" className="flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-white/[0.08] p-1 [scrollbar-width:none]">
          {formats.map((f, i) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              data-tab={i}
              aria-selected={i === index}
              onClick={() => go(i)}
              className="relative shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-white/60"
            >
              {i === index ? <motion.span layoutId="format-tab" transition={{ duration: 0.4, ease: EASE_OUT }} className="absolute inset-0 rounded-full bg-white" /> : null}
              <span className={cn("relative", i === index ? "font-medium text-[#191919]" : "text-white/70 hover:text-white")}>{f.name}</span>
            </button>
          ))}
        </div>
      </div>
      <p className="sr-only" aria-live="polite">
        {formats[index] ? `${formats[index].name}, ${index + 1} de ${count}` : ""}
      </p>
    </section>
  );
}

/** La hoja: área, nombre y el esqueleto de sus campos (tantos renglones como datos pide, hasta cinco). */
function Sheet({ format: f, dim }: { format: FormatSummary; dim: boolean }) {
  const rows = Math.max(3, Math.min(5, f.fieldCount || 4));
  const widths = [42, 58, 32, 50, 38];
  return (
    <span className={cn("flex h-full flex-col transition-[filter] duration-500", dim && "[filter:saturate(.6)_brightness(.93)]")}>
      <span className="flex items-center justify-between gap-2">
        <span className="truncate text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">{f.category ?? "General"}</span>
        {!f.published ? <span className="shrink-0 rounded-full bg-foreground px-2 py-0.5 text-[10px] font-medium text-background">Borrador</span> : null}
      </span>
      <span className="mt-2 line-clamp-2 text-[17px] font-semibold leading-tight text-[#191919]">{f.name}</span>
      <span className="mt-1 flex flex-1 flex-col justify-start overflow-hidden">
        {Array.from({ length: rows }).map((_, r) => (
            <span key={r} className="mt-3 block">
              <span className="block h-[5px] rounded-full bg-[#e4e7e1]" style={{ width: `${widths[r]}%` }} />
              <span className="mt-1.5 block h-6 rounded-[7px] bg-[#f5f6f3] shadow-[inset_0_0_0_1px_rgb(25_25_25/0.05)]" />
            </span>
          ))}
      </span>
    </span>
  );
}
