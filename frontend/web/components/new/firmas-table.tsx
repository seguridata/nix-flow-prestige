"use client";

import { Check, Plus } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { METHOD_LABELS, describeSequence, ruleHas, ruleProblem, toggleRuleMethod, type MethodRule } from "@/libs/method-rule";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import type { SignatureMethod } from "@/libs/types";

export interface FirmasTableRow {
  id: string;
  name: string;
  role: "FIRMANTE" | "REVISOR";
  rule: MethodRule;
}

/** Iniciales para el círculo de cada persona. */
function initials(text: string) {
  const parts = text.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toLocaleUpperCase("es-MX") || "?";
}

/** Encabezado corto de la columna: «Digital», «Biométrica», «Avanzada». */
function shortLabel(m: SignatureMethod) {
  const text = METHOD_LABELS[m].replace(/^Firma /, "");
  return text.charAt(0).toLocaleUpperCase("es-MX") + text.slice(1);
}

const DOTS = ["bg-primary text-foreground", "bg-[#8b7fd6] text-white", "bg-[#e0904a] text-white", "bg-[#4a9fd6] text-white"];

/**
 * Qué firma cada quien: personas en filas y tipos de firma en columnas. Cada casilla marcada es una firma que esa
 * persona hará, en el orden en que se marcaron (se lee debajo del nombre).
 */
export function FirmasTable({
  rows,
  methods,
  onChange,
}: {
  rows: FirmasTableRow[];
  methods: SignatureMethod[];
  onChange: (id: string, rule: MethodRule) => void;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      <table className="w-full min-w-[640px] border-separate border-spacing-y-1.5 text-left">
        <caption className="sr-only">Tipos de firma de cada persona</caption>
        <thead>
          <tr>
            <th scope="col" className="pb-2 pl-4 text-xs font-medium text-muted-foreground">
              Persona
            </th>
            {methods.map((m) => (
              <th key={m} scope="col" className="px-1.5 pb-2 text-center text-[13px] font-semibold leading-tight">
                {shortLabel(m)}
              </th>
            ))}
            <th scope="col" className="pb-2 pr-4 text-right text-xs font-medium text-muted-foreground">
              Firmas
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const count = row.rule.filter((s) => s.length).length;
            const problem = ruleProblem(row.rule.length ? row.rule : null);
            return (
              <motion.tr
                key={row.id}
                initial={reduce ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: reduce ? 0 : 0.05 * i, ease: EASE_OUT }}
                className={cn("align-middle", count === 0 || problem ? "bg-destructive/[0.05]" : "bg-foreground/[0.025]")}
              >
                <th scope="row" className="rounded-l-2xl py-3 pl-4 pr-3 font-normal">
                  <span className="flex items-center gap-3">
                    <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold", DOTS[i % DOTS.length])}>
                      {initials(row.name)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-semibold">{row.name}</span>
                      <span className={cn("block text-xs", problem || count === 0 ? "text-destructive" : "text-muted-foreground")}>
                        {problem ?? (count === 0 ? "Marca al menos una firma" : describeSequence(row.rule))}
                      </span>
                    </span>
                  </span>
                </th>
                {methods.map((m) => {
                  const on = ruleHas(row.rule, m);
                  return (
                    <td key={m} className="px-1.5 py-2 text-center">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        aria-label={`${METHOD_LABELS[m]} para ${row.name}`}
                        onClick={() => onChange(row.id, toggleRuleMethod(row.rule, m))}
                        className={cn(
                          "inline-flex size-10 items-center justify-center rounded-xl outline-none transition-[background-color,box-shadow,transform] focus-visible:ring-2 focus-visible:ring-ring active:scale-95",
                          on ? "bg-primary text-foreground" : "text-muted-foreground/60 shadow-[inset_0_0_0_1.5px_rgba(25,25,25,0.12)] hover:bg-background hover:text-foreground",
                        )}
                      >
                        {on ? (
                          <motion.span key="on" initial={reduce ? false : { scale: 0.4 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 26 }}>
                            <Check className="size-4" strokeWidth={2.6} aria-hidden />
                          </motion.span>
                        ) : (
                          <Plus className="size-3.5" aria-hidden />
                        )}
                      </button>
                    </td>
                  );
                })}
                <td className="rounded-r-2xl py-3 pr-4 text-right text-xs text-muted-foreground tabular-nums">
                  {count === 1 ? "1 firma" : `${count} firmas`}
                </td>
              </motion.tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
