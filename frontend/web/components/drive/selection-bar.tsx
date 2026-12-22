"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { X } from "lucide-react";

import { cn } from "@/libs/utils";

export interface SelectionAction {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  disabled?: boolean;
  /** Acción que destruye (eliminar): va al final y en tono de alerta. */
  destructive?: boolean;
  /** Texto para lectores de pantalla y tooltip cuando la acción está deshabilitada. */
  hint?: string;
}

/**
 * Barra carbón flotante con lo que se puede hacer con la selección. Aparece al elegir el primer elemento
 * y se va al limpiar. Escape también limpia (lo maneja la página).
 */
export function SelectionBar({
  count,
  total,
  actions,
  onSelectAll,
  onClear,
}: {
  count: number;
  total: number;
  actions: SelectionAction[];
  onSelectAll: () => void;
  onClear: () => void;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence>
      {count > 0 ? (
        <motion.div
          key="selection-bar"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
          transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
          className="pointer-events-none fixed bottom-6 left-0 right-[var(--companion,0px)] z-40 flex justify-center px-4"
        >
          <div
            role="toolbar"
            aria-label="Acciones con la selección"
            className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-2xl bg-secondary p-1.5 text-secondary-foreground shadow-[0_24px_60px_-20px_rgb(0_0_0/0.55)]"
          >
            <p aria-live="polite" className="flex items-center gap-2 px-3 text-sm">
              <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 font-mono text-xs font-semibold text-primary-foreground tabular-nums">
                {count}
              </span>
              <span className="whitespace-nowrap">{count === 1 ? "seleccionado" : "seleccionados"}</span>
            </p>
            {count < total ? (
              <BarButton onClick={onSelectAll}>Seleccionar todo</BarButton>
            ) : null}
            <span aria-hidden className="mx-1 hidden h-6 w-px bg-white/20 sm:block" />
            {actions.map((a) => (
              <BarButton key={a.label} onClick={a.onClick} disabled={a.disabled} title={a.disabled ? a.hint : undefined} destructive={a.destructive}>
                <a.icon className="size-4" />
                {a.label}
              </BarButton>
            ))}
            <span aria-hidden className="mx-1 hidden h-6 w-px bg-white/20 sm:block" />
            <BarButton onClick={onClear} aria-label="Quitar la selección">
              <X className="size-4" />
              <span className="sr-only sm:not-sr-only">Limpiar</span>
            </BarButton>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function BarButton({
  destructive,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { destructive?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-sm font-medium outline-none transition-colors",
        "hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent",
        destructive && "text-[#ff8a80] hover:bg-[#ff8a80]/15",
        className,
      )}
    />
  );
}
