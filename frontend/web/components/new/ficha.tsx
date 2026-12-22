"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import * as SwitchPrimitive from "@radix-ui/react-switch";

import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/** Resorte de la ficha: llega rápido y se asienta sin rebotar de más. */
export const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

/**
 * Los controles de «Enviar a firma» (Envío 7 · Ficha). Todos salen de `control`: misma altura, radio, borde y foco,
 * sea texto, lista, opción, interruptor, persona o archivo.
 */
export const control = cn(
  "flex h-14 w-full min-w-0 items-center rounded-[14px] bg-background text-left text-base text-foreground sm:text-[15px]",
  "shadow-[inset_0_0_0_1px_#858d87] outline-none transition-[box-shadow,background-color] duration-200 hover:shadow-[inset_0_0_0_1px_var(--foreground)]",
  "focus-visible:shadow-[inset_0_0_0_2px_var(--brand-green-ink)] disabled:cursor-not-allowed disabled:opacity-50",
  "aria-[invalid=true]:shadow-[inset_0_0_0_2px_var(--destructive)] data-[state=open]:shadow-[inset_0_0_0_2px_var(--brand-green-ink)]",
);

export function ControlInput({ className, ...props }: React.ComponentProps<"input">) {
  return <input data-slot="control" className={cn(control, "px-4 placeholder:text-muted-foreground", className)} {...props} />;
}

export function ControlSelect({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <div className="relative min-w-0">
      <select data-slot="control" className={cn(control, "cursor-pointer appearance-none truncate pl-4 pr-10", className)} {...props}>
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} />
    </div>
  );
}

/** Dos o tres opciones a la vista; la elegida va en carbón. Es un grupo de radios nativos: las flechas ya funcionan. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const name = React.useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn(control, "gap-1 p-1")}>
      {options.map((o) => (
        <label
          key={o.value}
          className={cn(
            "relative flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center rounded-[10px] px-2 text-center text-sm font-medium leading-tight text-muted-foreground transition-colors duration-200 hover:text-foreground",
            "has-[:checked]:font-semibold has-[:checked]:text-background has-[:checked]:hover:text-background",
            "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-green-ink has-[:focus-visible]:ring-offset-2",
          )}
        >
          {value === o.value ? <motion.span layoutId={name} aria-hidden transition={SPRING} className="absolute inset-0 rounded-[10px] bg-foreground" /> : null}
          <input type="radio" className="sr-only" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span className="relative">{o.label}</span>
        </label>
      ))}
    </div>
  );
}

/** Texto que cambia deslizándose: el anterior sube y el nuevo entra desde abajo. */
export function SwapText({ text, className }: { text: string; className?: string }) {
  return (
    <span className={cn("relative block min-w-0 overflow-hidden", className)}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className="block truncate"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.28, ease: EASE_OUT }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Lo opcional queda guardado: el encabezado dice qué hay puesto y, al tocarlo, se despliega. */
export function Accordion({ title, summary, defaultOpen = false, children }: { title: string; summary: string; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(defaultOpen);
  const reduce = useReducedMotion();
  const id = React.useId();
  return (
    <section className="border-t border-[#e3e6e0]">
      <h2>
        <button
          type="button"
          id={`${id}-t`}
          aria-expanded={open}
          aria-controls={`${id}-p`}
          onClick={() => setOpen((o) => !o)}
          className="group/acc flex min-h-[76px] w-full items-center gap-4 rounded-[14px] py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">{title}</span>
            <SwapText text={summary} className="text-[13px] font-normal text-muted-foreground" />
          </span>
          <motion.span
            aria-hidden
            animate={{ rotate: open ? 180 : 0 }}
            transition={SPRING}
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-full transition-colors duration-300",
              open ? "bg-primary text-foreground" : "bg-foreground/[0.06] group-hover/acc:bg-foreground/[0.12]",
            )}
          >
            <ChevronDown className="size-4" strokeWidth={2} />
          </motion.span>
        </button>
      </h2>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="panel"
            id={`${id}-p`}
            role="region"
            aria-labelledby={`${id}-t`}
            initial={{ height: 0, overflow: "hidden" }}
            animate={{ height: "auto", transitionEnd: { overflow: "visible" } }}
            exit={{ height: 0, overflow: "hidden" }}
            transition={{ duration: reduce ? 0 : 0.42, ease: EASE_OUT }}
          >
            {React.Children.toArray(children).map((child, i) => (
              <motion.div
                key={i}
                className="border-t border-[#e3e6e0]"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={{ duration: 0.42, delay: reduce ? 0 : 0.06 + i * 0.05, ease: EASE_OUT }}
              >
                {child}
              </motion.div>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

/** Sí o no, con el estado escrito: todo el campo se puede tocar. */
export function ToggleControl({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <SwitchPrimitive.Root checked={checked} onCheckedChange={onChange} aria-label={label} className={cn(control, "group/toggle cursor-pointer justify-between gap-4 px-4")}>
      <SwapText text={checked ? "Se pide una vez" : "No se pide"} />
      <span aria-hidden className="flex h-[26px] w-11 shrink-0 items-center rounded-full bg-[#858d87] p-[3px] transition-colors duration-200 group-data-[state=checked]/toggle:bg-primary">
        <SwitchPrimitive.Thumb className="block size-5 rounded-full bg-white shadow-[0_1px_3px_rgb(25_25_25/0.3)] transition-transform duration-300 ease-[cubic-bezier(0.34,1.4,0.64,1)] data-[state=checked]:translate-x-[18px]" />
      </span>
    </SwitchPrimitive.Root>
  );
}

/** Renglón de la ficha: etiqueta a la izquierda y control a la derecha; en espacios angostos, uno sobre otro. */
export const rowClass =
  "grid grid-cols-[minmax(0,1fr)] gap-2.5 border-t border-[#e3e6e0] py-4 first:border-t-0 @xl:grid-cols-[180px_minmax(0,1fr)] @xl:items-center @xl:gap-7";

export function FichaRow({
  label,
  hint,
  htmlFor,
  error,
  children,
}: {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  htmlFor?: string;
  error?: React.ReactNode;
  children: React.ReactNode;
}) {
  const Label = htmlFor ? "label" : "p";
  return (
    <div className={rowClass}>
      <div className={cn(!label && "hidden @xl:block")}>
        {label ? (
          <Label {...(htmlFor ? { htmlFor } : {})} className="block text-sm font-semibold">
            {label}
          </Label>
        ) : null}
        {hint ? <p className="text-[13px] leading-snug text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="min-w-0">
        {children}
        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Color de cada persona, por su lugar en el orden. */
const TONES = ["bg-primary text-foreground", "bg-[#6f61cc] text-white", "bg-[#e08a3c] text-foreground", "bg-[#2f7fb5] text-white"];

export function PersonDot({ index, name }: { index: number; name: string }) {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  const initials = ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toLocaleUpperCase("es-MX");
  return (
    <span
      aria-hidden
      className={cn("flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold", initials ? TONES[index % TONES.length] : "bg-muted text-muted-foreground")}
    >
      {initials || index + 1}
    </span>
  );
}
