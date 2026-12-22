"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { shortHash } from "@/libs/envelope-status";
import { cn } from "@/libs/utils";

/** Huella en mono y recortada; al tocarla se copia completa. «Copiado» se dice en texto, no solo con el icono. */
export function HashChip({
  value,
  label,
  head = 8,
  tail = 4,
  className,
}: {
  value: string;
  /** Para lectores de pantalla: qué huella es (p. ej. "SHA-256 del original"). */
  label?: string;
  head?: number;
  tail?: number;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* El portapapeles puede estar bloqueado: el valor completo sigue en el atributo title. */
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title={value}
      aria-label={label ? `Copiar ${label}` : "Copiar la huella completa"}
      className={cn(
        "relative inline-flex h-8 max-w-full shrink-0 items-center gap-2 rounded-full bg-[#eff1ec] px-3 font-mono text-[13px] text-[#48545c] outline-none transition-colors duration-200 after:absolute after:-inset-1.5 hover:bg-[#e0e4db] hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink",
        className,
      )}
    >
      <span aria-live="polite" className={cn("truncate", copied && "font-sans font-medium text-foreground")}>
        {copied ? "Copiado" : shortHash(value, head, tail)}
      </span>
      {copied ? <Check className="size-3.5 shrink-0" strokeWidth={2.4} aria-hidden /> : <Copy className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden />}
    </button>
  );
}
