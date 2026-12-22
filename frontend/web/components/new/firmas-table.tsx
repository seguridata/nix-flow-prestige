"use client";

import { Check } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { PersonDot } from "@/components/new/ficha";
import { METHOD_LABELS, ruleHas, ruleProblem, toggleRuleMethod, type MethodRule } from "@/libs/method-rule";
import { cn } from "@/libs/utils";
import type { SignatureMethod } from "@/libs/types";

export interface FirmasTableRow {
  id: string;
  name: string;
  rule: MethodRule;
}

/** Encabezado corto de la columna: «Digital», «Biométrica», «Avanzada». */
function shortLabel(m: SignatureMethod) {
  if (m === "CERTIFICADO_UNICO") return "Un solo uso";
  const text = METHOD_LABELS[m].replace(/^Firma /, "");
  return text.charAt(0).toLocaleUpperCase("es-MX") + text.slice(1);
}

/**
 * Qué firma cada quien: personas en renglones y tipos de firma en columnas. Cada casilla marcada es una firma que esa
 * persona hará; si son varias, la casilla dice en qué orden. En espacios angostos cada tipo lleva su nombre al lado.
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
  const grid = "@min-[44rem]:grid @min-[44rem]:grid-cols-[minmax(140px,1fr)_repeat(var(--cols),60px)] @min-[44rem]:items-center";
  return (
    <div style={{ "--cols": methods.length } as React.CSSProperties}>
      <div aria-hidden className={cn("hidden pb-2.5 text-xs font-semibold", grid)}>
        <span className="text-[13px]">Persona</span>
        {methods.map((m) => (
          <span key={m} className="text-center font-medium leading-tight tracking-[-0.01em]">
            {shortLabel(m)}
          </span>
        ))}
      </div>
      <ul aria-label="Firmas de cada persona">
        {rows.map((row, i) => {
          const steps = row.rule.filter((s) => s.length);
          const problem = steps.length ? ruleProblem(row.rule) : "Marca al menos una firma";
          const choice = steps.some((s) => s.length > 1);
          return (
            <li key={row.id} className={cn("border-t border-[#e3e6e0] py-3", grid)}>
              <div className="flex min-w-0 items-center gap-2.5 pr-1">
                <PersonDot index={i} name={row.name} />
                <span className="min-w-0">
                  <span className="line-clamp-2 break-words text-[15px] font-semibold leading-tight" title={row.name}>
                    {row.name}
                  </span>
                  <span className={cn("block text-[13px] leading-snug", problem ? "text-destructive" : "text-muted-foreground")}>
                    {problem ?? `${steps.length} ${steps.length === 1 ? "firma" : "firmas"}${choice ? ", a elegir" : ""}`}
                  </span>
                </span>
              </div>
              <div role="group" aria-label={`Firmas de ${row.name}`} className="mt-3 grid grid-cols-2 gap-2 @md:grid-cols-3 @min-[44rem]:contents">
                {methods.map((m) => {
                  const on = ruleHas(row.rule, m);
                  const order = steps.findIndex((s) => s.includes(m)) + 1;
                  return (
                    <button
                      key={m}
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      aria-label={`${METHOD_LABELS[m]} para ${row.name}${on && steps.length > 1 ? `, firma ${order}` : ""}`}
                      onClick={() => onChange(row.id, toggleRuleMethod(row.rule, m))}
                      className={cn(
                        "group/check flex h-12 min-w-0 items-center justify-between gap-2 rounded-[14px] px-3 text-left text-sm font-medium shadow-[inset_0_0_0_1px_#858d87] outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink",
                        "@min-[44rem]:h-11 @min-[44rem]:justify-center @min-[44rem]:px-0 @min-[44rem]:shadow-none",
                      )}
                    >
                      <span aria-hidden className="min-w-0 truncate @min-[44rem]:hidden">
                        {shortLabel(m)}
                      </span>
                      <span
                        aria-hidden
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-[10px] text-[13px] font-bold transition-[background-color,box-shadow,transform] duration-200 group-active/check:scale-90 @min-[44rem]:size-8",
                          on ? "bg-primary text-foreground" : "shadow-[inset_0_0_0_1.5px_#858d87] group-hover/check:shadow-[inset_0_0_0_1.5px_var(--foreground)]",
                        )}
                      >
                        {on ? (
                          <motion.span initial={reduce ? false : { scale: 0.4 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 26 }}>
                            {steps.length > 1 ? order : <Check className="size-4" strokeWidth={2.6} />}
                          </motion.span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
