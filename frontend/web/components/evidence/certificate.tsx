"use client";

import { useId } from "react";
import { Clock, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { METHOD_ICONS } from "@/libs/method-icons";
import { METHOD_LABELS } from "@/libs/method-rule";
import { EASE_OUT } from "@/libs/motion";
import type { SignatureMethod } from "@/libs/types";

export interface CertificateSigner {
  name: string;
  role?: string;
  status: string;
  method?: string | null;
  signedAt: string | null;
}

const when = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
const isMethod = (m: string | null | undefined): m is SignatureMethod => Boolean(m && m in METHOD_LABELS);

/**
 * La constancia: qué documento es, qué se comprobó y quién firmó, como un papel que se puede presentar. El sello solo
 * aparece con `sealed`, que quien la usa pone únicamente cuando el verificador del servidor confirmó el expediente.
 */
export function Certificate({
  eyebrow,
  title,
  lead,
  sealed = false,
  signers,
  children,
  footer,
}: {
  eyebrow: string;
  title: string;
  lead: React.ReactNode;
  sealed?: boolean;
  signers: CertificateSigner[];
  /** Lo que va entre el resumen y las firmas (p. ej. las diferencias que reportó el verificador). */
  children?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <motion.section
      aria-label={eyebrow}
      initial={{ opacity: 0, y: 26 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: EASE_OUT }}
      className="relative min-w-0 rounded-md bg-background px-7 pb-8 pt-9 shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_60px_100px_-60px_rgb(25_25_25/0.55)] before:pointer-events-none before:absolute before:inset-3 before:rounded-[3px] before:border before:border-[#dfe3da] sm:px-[68px] sm:pb-10 sm:pt-16 sm:before:inset-3.5"
    >
      <div className="flex flex-col-reverse items-start justify-between gap-5 sm:flex-row sm:gap-8">
        <div className="min-w-0">
          <p className="text-base text-muted-foreground">{eyebrow}</p>
          <h1 className="mt-3 text-balance break-words text-[clamp(32px,2.8vw,52px)] font-medium leading-[1.08] tracking-[-0.045em]">{title}</h1>
        </div>
        {sealed ? <Seal /> : null}
      </div>
      <div className="mt-6 max-w-[760px] text-pretty text-[19px] leading-[1.42] tracking-[-0.015em] sm:text-2xl sm:leading-[1.4]" role="status">
        {lead}
      </div>
      {children}
      <ul aria-label="Firmas" className="mt-10 grid gap-x-9 gap-y-8 sm:grid-cols-2 xl:grid-cols-3">
        {signers.map((s, i) => {
          const signed = s.status === "FIRMADO";
          const rejected = s.status === "RECHAZADO";
          const Icon = signed ? (isMethod(s.method) ? METHOD_ICONS[s.method] : METHOD_ICONS.ACCEPT) : rejected ? X : Clock;
          const act = signed ? (s.role === "REVISOR" ? "Revisó" : "Firmó") : rejected ? "Rechazó el documento" : "Todavía no firma";
          return (
            <motion.li
              key={i}
              className="min-w-0"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.25 + Math.min(i, 8) * 0.1, ease: EASE_OUT }}
            >
              <div className="mb-3 border-b border-foreground pb-3">
                <Icon className={signed ? "size-9 text-brand-green-ink" : "size-9 text-muted-foreground"} strokeWidth={1.3} aria-hidden />
              </div>
              <p className="break-words text-[17px] font-semibold leading-snug">{s.name}</p>
              <p className="text-sm leading-normal text-muted-foreground">
                {act}
                {signed && isMethod(s.method) ? `. ${METHOD_LABELS[s.method]}` : ""}
              </p>
              {s.signedAt ? <p className="text-sm leading-normal tabular-nums text-muted-foreground">{when.format(new Date(s.signedAt))}</p> : null}
            </motion.li>
          );
        })}
      </ul>
      {footer ? <div className="mt-11 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[#e3e6e0] pt-6">{footer}</div> : null}
    </motion.section>
  );
}

/** Sello verde con el texto en círculo: cae girando y se asienta. */
function Seal() {
  const path = useId();
  const reduce = useReducedMotion();
  return (
    <motion.svg
      viewBox="0 0 120 120"
      role="img"
      aria-label="Expediente íntegro"
      className="size-24 shrink-0 sm:size-[132px]"
      initial={reduce ? false : { opacity: 0, scale: 1.9, rotate: -50 }}
      animate={{ opacity: 1, scale: 1, rotate: 0 }}
      transition={{ type: "spring", stiffness: 170, damping: 17, delay: 0.35 }}
    >
      <defs>
        <path id={path} d="M60 60m-43 0a43 43 0 1 1 86 0a43 43 0 1 1-86 0" />
      </defs>
      <circle cx="60" cy="60" r="58" fill="var(--primary)" />
      <circle cx="60" cy="60" r="33" fill="none" stroke="var(--foreground)" strokeWidth="1.2" />
      <text fontSize="9.5" fontWeight="600" letterSpacing="2.15" fill="var(--foreground)">
        <textPath href={`#${path}`}>EXPEDIENTE ÍNTEGRO · SEGURIDATA ·</textPath>
      </text>
      <motion.path
        d="M46 61l10 10 19-21"
        fill="none"
        stroke="var(--foreground)"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduce ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.5, delay: 0.8, ease: EASE_OUT }}
      />
    </motion.svg>
  );
}
