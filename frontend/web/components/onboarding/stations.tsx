"use client";

import { useRef } from "react";
import { Check, FileText, IdCard, ImageUp, PenLine, ScanFace, UserCheck, X } from "lucide-react";
import { motion } from "motion/react";

import { EASE_OUT } from "@/libs/motion";
import type { OnboardingStep } from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";

const ICONS = { consent: FileText, ine: IdCard, liveness: ScanFace, review: UserCheck, enabled: PenLine } as const;
const STATE_TEXT = { done: "Listo", current: "Ahora", todo: "Después", stopped: "Detenido" } as const;

/**
 * Las cinco etapas del alta como estaciones: la que se abre crece y las demás quedan a la vista. La de ahora va en
 * carbón; el estado también se lee en el icono y en el texto, no solo en el color.
 */
export function Stations({
  steps,
  dates,
  open,
  onOpen,
  children,
}: {
  steps: OnboardingStep[];
  /** Cuándo se completó cada etapa, si quedó registrado. */
  dates: Partial<Record<OnboardingStep["id"], string>>;
  open: OnboardingStep["id"];
  onOpen: (id: OnboardingStep["id"]) => void;
  /** Contenido de la estación abierta. */
  children: React.ReactNode;
}) {
  return (
    <ol aria-label="Etapas del alta" className="flex flex-col gap-2.5 lg:min-h-[470px] lg:flex-row">
      {steps.map((s, i) => {
        const on = s.id === open;
        const Icon = s.state === "done" ? Check : s.state === "stopped" ? X : ICONS[s.id];
        return (
          <motion.li
            key={s.id}
            id={s.id === "review" ? "decision" : undefined}
            aria-current={s.state === "current" ? "step" : undefined}
            initial={{ opacity: 0, y: 26 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.06 * i, ease: EASE_OUT }}
            className={cn(
              "min-w-0 scroll-mt-28 overflow-hidden rounded-[30px] transition-[flex-grow] duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none lg:shrink lg:basis-0",
              on ? "lg:grow-[3.2]" : "lg:grow",
              s.state === "done" && "bg-[#e2f0bd]",
              s.state === "current" && "bg-foreground text-background",
              (s.state === "todo" || s.state === "stopped") && "bg-[#e6e9e1]",
            )}
          >
            <button
              type="button"
              aria-expanded={on}
              onClick={() => onOpen(s.id)}
              className={cn(
                "group/est flex w-full items-center gap-4 rounded-[30px] p-[18px] text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-green-ink lg:flex-col lg:items-start lg:p-7",
                on ? "lg:gap-6" : "lg:h-full lg:justify-between",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "grid size-14 shrink-0 place-items-center rounded-full transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/est:scale-105",
                  s.state === "done" || s.state === "current" ? "bg-primary text-foreground" : "bg-background",
                )}
              >
                <Icon className="size-[22px]" strokeWidth={s.state === "done" ? 2.5 : 1.6} />
              </span>
              <span className="min-w-0">
                <span className={cn("block font-medium leading-[1.15] tracking-[-0.03em]", on ? "text-2xl lg:text-[34px]" : "text-xl")}>{s.label}</span>
                <span className="mt-1 block text-[15px] opacity-80">
                  {dates[s.id] ?? STATE_TEXT[s.state]}
                  {s.state === "done" && dates[s.id] ? <span className="sr-only">, listo</span> : null}
                </span>
              </span>
            </button>
            {on ? (
              <motion.div
                className="max-w-[600px] px-[18px] pb-6 text-base leading-normal lg:px-7 lg:pb-8 lg:text-[17px]"
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55, delay: 0.15, ease: EASE_OUT }}
              >
                {children}
              </motion.div>
            ) : null}
          </motion.li>
        );
      })}
    </ol>
  );
}

const base =
  "group/b inline-flex min-h-[52px] items-center gap-3 rounded-full text-[15px] font-semibold outline-none transition-[background-color,transform,opacity] duration-300 focus-visible:ring-2 focus-visible:ring-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 [&_svg]:size-[18px]";

/** Acción principal de la estación: verde sobre carbón o carbón sobre claro. */
export function StationCta({ dark, icon: Icon = Check, children, className, ...props }: React.ComponentProps<"button"> & { dark: boolean; icon?: typeof Check }) {
  return (
    <button
      type="button"
      className={cn(base, "w-full justify-between pl-6 pr-1.5", dark ? "bg-primary text-foreground hover:bg-[#93cc11] focus-visible:ring-white focus-visible:ring-offset-foreground" : "bg-foreground text-background hover:bg-[#2b2b2b] focus-visible:ring-brand-green-ink", className)}
      {...props}
    >
      {children}
      <span aria-hidden className={cn("grid size-10 place-items-center rounded-full transition-transform duration-500 group-hover/b:scale-105", dark ? "bg-foreground text-background" : "bg-primary text-foreground")}>
        <Icon strokeWidth={1.9} />
      </span>
    </button>
  );
}

export function StationButton({ dark, children, className, ...props }: React.ComponentProps<"button"> & { dark: boolean }) {
  return (
    <button
      type="button"
      className={cn(base, "justify-center px-6", dark ? "bg-white/[0.14] hover:bg-white/[0.22] focus-visible:ring-white focus-visible:ring-offset-foreground" : "bg-foreground/[0.08] hover:bg-foreground/[0.14] focus-visible:ring-brand-green-ink", className)}
      {...props}
    >
      {children}
    </button>
  );
}

/** Una cara de la INE: dice si ya está guardada y, si se puede, deja elegir la imagen. No la muestra: eso es de la mesa de control. */
export function IneSlot({ label, loaded, dark, disabled, locked, onPick }: { label: string; loaded: boolean; dark: boolean; disabled: boolean; /** Alta cerrada: solo se consulta. */ locked: boolean; onPick: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={cn("flex min-h-[68px] items-center gap-3.5 rounded-[18px] py-2.5 pl-4 pr-2.5", dark ? "bg-white/[0.09]" : "bg-background/80")}>
      {loaded ? <Check className={cn("size-5 shrink-0", dark ? "text-primary" : "text-brand-green-ink")} strokeWidth={2.4} aria-hidden /> : <ImageUp className="size-5 shrink-0" strokeWidth={1.6} aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">INE, {label}</span>
        <span className="block text-[13px] opacity-75">{loaded ? "Guardada y cifrada" : "Falta cargar"}</span>
      </span>
      {locked ? null : (
        <>
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            disabled={disabled}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onPick(file);
              e.target.value = "";
            }}
          />
          <StationButton dark={dark} disabled={disabled} className="min-h-11 px-[18px] text-sm" onClick={() => input.current?.click()} aria-label={`${loaded ? "Reemplazar" : "Elegir"} la imagen del ${label}`}>
            {loaded ? "Reemplazar" : "Elegir"}
          </StationButton>
        </>
      )}
    </div>
  );
}
