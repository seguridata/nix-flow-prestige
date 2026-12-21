"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Zap } from "lucide-react";

import { cellText, type LookupTable } from "@/libs/lookup";
import { answerColumn, buildQuickQuery, quickFields } from "@/libs/lookup-quick-test";
import { EASE_OUT } from "@/libs/motion";
import { testLookupQuery } from "@/services/lookup-tables-service";

const PERSONISH = /respon|nombre|persona|firma|aprueba|quien|quién|correo|email/i;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Banda carbón de la hoja viva: escribes datos de ejemplo y se marca en la tabla la fila que respondería. La prueba
 * completa (con operadores y el porqué de cada fila) sigue abajo, en «Prueba detallada».
 */
export function QuickTestBar({ table, onWinner }: { table: LookupTable; onWinner: (rowId: string | null) => void }) {
  const reduce = useReducedMotion();
  const fields = useMemo(() => quickFields(table.columns.filter((c) => !PERSONISH.test(c.label))), [table.columns]);
  const answer = useMemo(() => answerColumn(table.columns, fields.flatMap((f) => f.conditions.map((c) => c.column))), [table.columns, fields]);
  const [values, setValues] = useState<Record<string, string>>({});
  const query = useDebounced(useMemo(() => buildQuickQuery(table.key, fields, values), [table.key, fields, values]), 350);

  const test = useQuery({
    queryKey: ["lookup-quick-test", table.id, table.revision, query],
    queryFn: () => testLookupQuery(table.id, query!, {}),
    enabled: !!query,
    staleTime: 30_000,
  });
  const first = query ? (test.data?.first ?? null) : null;
  const winnerId = first?.rowId ?? null;
  useEffect(() => onWinner(winnerId), [winnerId, onWinner]);

  if (fields.length === 0) return null;
  const answerText = first && answer ? cellText(first.values[answer.key]) : "";
  const status = !query
    ? "Escribe datos de ejemplo"
    : test.isFetching && !test.data
      ? "Probando…"
      : test.isError
        ? "No se pudo probar"
        : first
          ? `Coincide la fila ${first.order ?? first.position + 1}`
          : "Ninguna fila coincide";

  return (
    <section aria-label="Prueba una consulta" className="flex flex-wrap items-center gap-2.5 rounded-[1.5rem] bg-foreground px-4 py-3 text-background sm:px-5">
      <span className="flex items-center gap-2 pr-1 text-sm text-white/70">
        <Zap className="size-4 text-primary" aria-hidden /> Prueba una consulta
      </span>
      {fields.map((f) => (
        <label key={f.id} className="flex h-10 items-center gap-2 rounded-full bg-white/[0.08] pl-3.5 pr-1.5 text-sm transition-colors focus-within:bg-white/[0.14]">
          <span className="text-white/60">{f.label}</span>
          {f.options?.length ? (
            <select
              value={values[f.id] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))}
              className="h-8 max-w-40 rounded-full bg-transparent pr-1 font-semibold text-white outline-none [&>option]:text-foreground"
            >
              <option value="">Cualquiera</option>
              {f.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={values[f.id] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))}
              inputMode={f.type === "number" ? "decimal" : undefined}
              type={f.type === "date" ? "date" : "text"}
              placeholder={f.type === "number" ? "0" : "Escribe"}
              className="h-8 w-28 bg-transparent font-semibold text-white outline-none placeholder:font-normal placeholder:text-white/35"
            />
          )}
        </label>
      ))}
      <ArrowRight className="mx-1 hidden size-4 text-white/40 sm:block" aria-hidden />
      <AnimatePresence mode="popLayout" initial={false}>
        {first && answerText ? (
          <motion.span
            key={first.rowId}
            initial={reduce ? false : { opacity: 0, scale: 0.92, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.4, ease: EASE_OUT }}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-primary pl-1.5 pr-4 text-sm font-semibold text-primary-foreground"
          >
            <span className="grid size-7 place-items-center rounded-full bg-foreground text-[10px] text-background">{answerText.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toLocaleUpperCase("es-MX")}</span>
            {answer?.label ? `${answer.label}: ` : ""}
            {answerText}
          </motion.span>
        ) : null}
      </AnimatePresence>
      <span role="status" aria-live="polite" className="ml-auto text-sm text-white/55">
        {status}
      </span>
    </section>
  );
}
