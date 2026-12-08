"use client";

import type { LucideIcon } from "lucide-react";

import { cn } from "@/libs/utils";

/** Conmutador de vista (lista, cuadrícula, tablero…). Mismo aspecto en Tareas y en Mis documentos. */
export function ViewToggle<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { id: T; label: string; icon: LucideIcon }[];
  /** Nombre accesible del grupo, p. ej. «Forma de ver las tareas». */
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md border border-border bg-background p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "inline-flex min-h-11 items-center gap-2 rounded-[6px] px-3.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            value === o.id ? "bg-foreground font-medium text-background" : "text-foreground hover:bg-muted",
          )}
        >
          <o.icon className="size-4" aria-hidden />
          {o.label}
        </button>
      ))}
    </div>
  );
}
