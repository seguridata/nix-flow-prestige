import Link from "next/link";
import type { Route } from "next";
import { ArrowRight } from "lucide-react";

import { cn } from "@/libs/utils";

/**
 * Acción principal de la línea Despacho: píldora carbón con la flecha en su propio círculo verde, que se adelanta al
 * pasar el cursor y se hunde un poco al presionar. Solo una por vista.
 */
export function PillCta({ href, children, className, label }: { href: string; children: React.ReactNode; className?: string; label?: string }) {
  return (
    <Link
      href={href as Route}
      aria-label={label}
      className={cn(
        "group/cta inline-flex h-11 w-fit items-center gap-2.5 rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]",
        className,
      )}
    >
      {children}
      <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/cta:translate-x-0.5 group-hover/cta:scale-105">
        <ArrowRight className="size-3.5" strokeWidth={2.25} aria-hidden />
      </span>
    </Link>
  );
}

/** Etiqueta pequeña en píldora. `tone` cambia el fondo; el texto siempre dice el estado (nunca solo el color). */
export function Tag({ children, tone = "neutral", className }: { children: React.ReactNode; tone?: "neutral" | "dark" | "good" | "bad"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium",
        tone === "neutral" && "bg-foreground/[0.06] text-muted-foreground",
        tone === "dark" && "bg-foreground text-background",
        tone === "good" && "bg-[#eaf5d0] text-brand-green-ink",
        tone === "bad" && "bg-[#fbe9e3] text-[#a33b1f]",
        className,
      )}
    >
      {children}
    </span>
  );
}
