"use client";

import { motion, useReducedMotion } from "motion/react";
import { useId } from "react";

import { cn } from "@/libs/utils";

export interface FilterOption<T extends string> {
  id: T;
  label: string;
  count: number;
}

/**
 * Filtro simple por estado con conteos. Es un grupo de botones (no pestañas): cambia la lista que
 * se ve, no navega. El botón activo se distingue por una placa elevada, peso de letra y
 * `aria-pressed`, no solo por color. La placa se desliza entre opciones (sin movimiento si el
 * sistema pide reducirlo).
 */
export function StatusFilter<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: FilterOption<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  const reduce = useReducedMotion();
  const plate = useId();
  return (
    <div className="-mx-1 overflow-x-auto px-1 pb-1 [mask-image:linear-gradient(90deg,#000_88%,transparent)] sm:[mask-image:none]">
      <div
        role="group"
        aria-label={label}
        className="inline-flex min-w-max items-center gap-1 rounded-xl border border-border/80 bg-muted/70 p-1 shadow-[inset_0_1px_2px_rgb(25_25_25/0.04)]"
      >
        {options.map((o) => {
          const active = o.id === value;
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(o.id)}
              className={cn(
                "relative inline-flex min-h-10 items-center gap-2 rounded-lg px-3.5 text-sm outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {active ? (
                <motion.span
                  layoutId={plate}
                  aria-hidden
                  transition={reduce ? { duration: 0 } : { type: "spring", bounce: 0.15, duration: 0.35 }}
                  className="absolute inset-0 rounded-lg border border-border/70 bg-background shadow-card"
                />
              ) : null}
              <span className="relative">{o.label}</span>
              <span
                className={cn(
                  "relative min-w-5 rounded-md px-1.5 text-center text-xs tabular-nums leading-5",
                  active ? "bg-foreground text-background" : "bg-background/70 text-muted-foreground",
                )}
              >
                {o.count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
