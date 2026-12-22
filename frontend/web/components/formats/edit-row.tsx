"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";

import { SPRING } from "@/components/new/ficha";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/** Botón secundario de las listas: píldora gris clara. */
export const pillButton =
  "inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-foreground/[0.07] px-5 text-[15px] font-medium outline-none transition-[background-color,transform] duration-200 hover:bg-foreground/[0.12] focus-visible:ring-2 focus-visible:ring-brand-green-ink active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50";

/** Botón redondo de icono, de 44 px. */
export const roundButton =
  "grid size-11 shrink-0 place-items-center rounded-full outline-none transition-colors duration-200 hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-brand-green-ink disabled:pointer-events-none disabled:opacity-30";

/** Marca de «elegido» en una lista de opciones que se pueden combinar. */
export const chip = (on: boolean) =>
  cn(
    "inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-[15px] font-medium outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 disabled:cursor-not-allowed",
    on ? "bg-foreground text-background" : "shadow-[inset_0_0_0_1px_#858d87] hover:shadow-[inset_0_0_0_1px_var(--foreground)]",
  );

/** Título de cada parte del formato, con su acción a la derecha. */
export function PartTitle({ id, headingRef, title, text, action }: { id: string; headingRef?: React.Ref<HTMLHeadingElement>; title: string; text?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0 max-w-[66ch]">
        <h2 id={id} ref={headingRef} tabIndex={-1} className="text-[28px] font-medium leading-tight tracking-[-0.03em] outline-none">
          {title}
        </h2>
        {text ? <p className="mt-1.5 text-pretty text-[15px] leading-snug text-muted-foreground">{text}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** Renglón que se abre para editarse: cerrado se lee en una línea; abierto muestra su ficha debajo. */
export function EditRow({ open, children, editor, className, ref, style }: { open: boolean; /** La línea de lectura. */ children: React.ReactNode; editor: React.ReactNode; className?: string; ref?: React.Ref<HTMLLIElement>; style?: React.CSSProperties }) {
  const reduce = useReducedMotion();
  return (
    <li
      ref={ref}
      style={style}
      className={cn(
        "relative border-b border-[#e3e6e0] transition-[background-color,border-radius,margin] duration-300",
        open ? "-mx-3 my-2 rounded-[20px] border-transparent bg-[#f3f5ef] px-3 @2xl:-mx-5 @2xl:px-5" : "hover:bg-[#f9faf7]",
        className,
      )}
    >
      {children}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="ficha"
            initial={{ height: 0, opacity: 0, overflow: "hidden" }}
            animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
            exit={{ height: 0, opacity: 0, overflow: "hidden" }}
            transition={{ duration: reduce ? 0 : 0.42, ease: EASE_OUT }}
          >
            <div className="border-t border-[#e3e6e0] pb-4">{editor}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

/** Flecha del renglón. */
export function RowChevron({ open }: { open: boolean }) {
  return (
    <motion.span aria-hidden animate={{ rotate: open ? 180 : 0 }} transition={SPRING} className="grid size-11 shrink-0 place-items-center">
      <ChevronDown className="size-4" strokeWidth={1.9} />
    </motion.span>
  );
}
