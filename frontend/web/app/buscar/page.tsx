"use client";

import Link from "next/link";
import type { Route } from "next";
import { Suspense, useMemo, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Bookmark, BookmarkCheck, Check, CircleAlert, SlidersHorizontal, UserPlus, Users, X } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { Tag } from "@/components/ui/pill-cta";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import {
  criterionValue,
  fetchFacets,
  hasListValue,
  removeCriterion,
  searchAll,
  setCriterion,
  toggleListValue,
  type FacetCount,
  type SearchDocument,
  type SearchFacets,
  type SearchResult,
} from "@/services/search-service";
import { useSession } from "@/store/session-store";

const EXAMPLES = [
  { q: "firmado:este-año", label: "Firmado este año" },
  { q: "firmado:semana-pasada", label: "Firmado la semana pasada" },
  { q: "estado:pendiente vence:esta-semana", label: "Vence esta semana" },
  { q: "estado:sin-enviar", label: "Sin enviar" },
];

const TZ = "America/Mexico_City";
const shortDate = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: TZ });
const longDate = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
const monthShort = new Intl.DateTimeFormat("es-MX", { month: "short", timeZone: "UTC" });
const monthLong = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric", timeZone: "UTC" });
const monthDate = (mes: string) => new Date(`${mes}-15T12:00:00Z`);
const clean = (s: string) => s.replace(/\.$/, "");

export default function BuscarPage() {
  return (
    <AppShell title="Buscar">
      <Suspense>
        <Buscar />
      </Suspense>
    </AppShell>
  );
}

function Buscar() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { signerId, tenantId } = useSession();
  const applied = params.get("q") ?? "";
  const [filtersOpen, setFiltersOpen] = useState(false);
  const saved = useSavedSearches(`${tenantId ?? ""}:${signerId ?? ""}`);

  function apply(q: string) {
    const next = q.replace(/\s+/g, " ").trim();
    router.replace((next ? `${pathname}?q=${encodeURIComponent(next)}` : pathname) as Route, { scroll: false });
  }

  const ready = Boolean(tenantId && signerId);
  const results = useInfiniteQuery({
    queryKey: ["search", tenantId, signerId, applied],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => searchAll(applied, { cursor: pageParam, limit: 25, signal }),
    getNextPageParam: (page) => page.siguiente ?? undefined,
    enabled: ready,
    placeholderData: keepPreviousData,
  });
  // Los conteos se quedan mientras llega la consulta nueva: los números cambian en su lugar, sin parpadeo.
  const facets = useQuery({
    queryKey: ["search-facets", tenantId, signerId, applied],
    queryFn: ({ signal }) => fetchFacets(applied, { signal }),
    enabled: ready,
    placeholderData: keepPreviousData,
  });

  const first: SearchResult | undefined = results.data?.pages[0];
  const docs = useMemo(() => results.data?.pages.flatMap((p) => p.documentos) ?? [], [results.data]);
  const total = facets.data?.total;
  const isSaved = saved.items.some((s) => s.q === applied);
  const activeFilters = (first?.criterios.length ?? 0) + (first?.texto.length ?? 0);

  return (
    <div className="mx-auto max-w-[1280px]">
      <motion.header
        initial={{ opacity: 0, y: 14, filter: "blur(6px)" }}
        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
        transition={{ duration: 0.8, ease: EASE_OUT }}
        className="flex flex-wrap items-end justify-between gap-6 pb-7 pt-4 sm:pt-8"
      >
        <div className="min-w-0">
          <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">Buscar</h1>
          <p className="mt-3 max-w-[60ch] text-pretty text-[17px] leading-relaxed text-muted-foreground">
            Reduce con los filtros; los conteos se actualizan al instante. Solo ves lo que tu cuenta puede ver.
          </p>
        </div>
        {applied ? (
          <button
            type="button"
            onClick={() => (isSaved ? saved.remove(applied) : saved.add(applied))}
            aria-pressed={isSaved}
            className="inline-flex h-11 items-center gap-2 rounded-full bg-foreground/[0.05] px-5 text-sm font-medium transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-foreground/[0.09] active:scale-[0.98]"
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={String(isSaved)} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={{ duration: 0.25, ease: EASE_OUT }}>
                {isSaved ? <BookmarkCheck aria-hidden className="size-4 text-brand-green-ink" /> : <Bookmark aria-hidden className="size-4" />}
              </motion.span>
            </AnimatePresence>
            {isSaved ? "Búsqueda guardada" : "Guardar esta búsqueda"}
          </button>
        ) : null}
      </motion.header>

      <div className="grid gap-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div>
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            aria-controls="search-facets"
            className="inline-flex h-11 items-center gap-2 rounded-full bg-background px-5 text-sm font-medium shadow-[0_0_0_1px_rgb(25_25_25/0.08)] lg:hidden"
          >
            <SlidersHorizontal aria-hidden className="size-4" />
            Filtros{activeFilters ? ` (${activeFilters})` : ""}
          </button>
          <div id="search-facets" className={cn(filtersOpen ? "mt-4 block" : "hidden", "lg:mt-0 lg:block")}>
            <FacetsPanel q={applied} facets={facets.data} loading={facets.isLoading} onChange={apply} />
          </div>
        </div>

        <div className="min-w-0">
          <SearchBar key={applied} initial={applied} total={total} onSubmit={apply} />

          {first && activeFilters > 0 ? (
            <ul className="mt-4 flex flex-wrap items-center gap-2" aria-label="Criterios aplicados">
              <AnimatePresence initial={false}>
                {first.texto.map((w) => (
                  <Chip key={`t-${w}`} label={`«${w}»`} onRemove={() => apply(removeWord(applied, w))} />
                ))}
                {first.criterios.map((c) => (
                  <Chip key={`${c.campo}-${c.valor}`} label={c.etiqueta} onRemove={() => apply(removeCriterion(applied, c.campo, c.valor))} />
                ))}
              </AnimatePresence>
              <li>
                <button type="button" onClick={() => apply("")} className="h-7 px-2 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                  Limpiar todo
                </button>
              </li>
            </ul>
          ) : !applied ? (
            <Suggestions saved={saved.items.map((s) => s.q)} onPick={apply} onForget={saved.remove} />
          ) : null}

          {first?.avisos.length ? (
            <div role="status" className="mt-4 flex gap-2 rounded-2xl bg-foreground/[0.04] p-4 text-sm">
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <ul className="space-y-1">
                {first.avisos.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {first && first.personas.length > 0 ? <People people={first.personas} /> : null}

          <div className="mt-6">
            {results.isLoading ? (
              <ResultsSkeleton />
            ) : results.isError ? (
              <div role="alert" className="rounded-[1.5rem] bg-background p-6 shadow-[0_0_0_1px_rgb(25_25_25/0.06)]">
                <p className="font-medium">No pudimos buscar.</p>
                <p className="mt-1 text-sm text-muted-foreground">Revisa tu conexión e inténtalo de nuevo.</p>
                <button type="button" onClick={() => void results.refetch()} className="mt-4 h-10 rounded-full bg-foreground px-5 text-sm font-medium text-background">
                  Reintentar
                </button>
              </div>
            ) : docs.length === 0 ? (
              <div className="rounded-[1.5rem] bg-background px-6 py-12 text-center shadow-[0_0_0_1px_rgb(25_25_25/0.06)]">
                <p className="text-lg font-medium">Sin resultados</p>
                <p className="mx-auto mt-2 max-w-[44ch] text-sm text-muted-foreground">Ningún documento que puedas ver cumple todos los criterios. Quita alguno o amplía el periodo.</p>
                {applied ? (
                  <button type="button" onClick={() => apply("")} className="mt-5 h-10 rounded-full bg-foreground/[0.06] px-5 text-sm font-medium hover:bg-foreground/[0.1]">
                    Limpiar búsqueda
                  </button>
                ) : null}
              </div>
            ) : (
              <Results docs={docs} />
            )}
            {results.hasNextPage && docs.length > 0 ? (
              <button
                type="button"
                onClick={() => void results.fetchNextPage()}
                disabled={results.isFetchingNextPage}
                className="mt-4 px-4 text-sm font-medium underline decoration-foreground/30 underline-offset-4 transition-colors hover:decoration-foreground disabled:opacity-60"
              >
                {results.isFetchingNextPage ? "Cargando…" : total && total > docs.length ? `Ver ${total - docs.length} más` : "Ver más"}
              </button>
            ) : null}
          </div>

          <Syntax />
        </div>
      </div>
    </div>
  );
}

/** Quita una palabra libre del texto (las criterios con etiqueta se quitan con `removeCriterion`). */
function removeWord(q: string, word: string): string {
  let removed = false;
  return q
    .split(/\s+/)
    .filter((t) => {
      if (!removed && t.replace(/^"|"$/g, "").toLowerCase() === word.toLowerCase()) {
        removed = true;
        return false;
      }
      return true;
    })
    .join(" ");
}

function SearchBar({ initial, total, onSubmit }: { initial: string; total: number | undefined; onSubmit: (q: string) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(draft);
      }}
      className="flex h-14 items-center gap-3 rounded-full bg-background pl-5 pr-1.5 shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_10px_30px_-18px_rgb(25_25_25/0.25)] transition-shadow focus-within:shadow-[0_0_0_2px_var(--color-foreground),0_10px_30px_-18px_rgb(25_25_25/0.25)]"
    >
      <label htmlFor="q" className="sr-only">
        Buscar documentos y personas
      </label>
      <input
        id="q"
        type="search"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder='Ej.: contrato firmado:2026 firmante:"Olga Ruiz"'
        className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        autoFocus={!initial}
        spellCheck={false}
      />
      {typeof total === "number" ? (
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={total}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.3, ease: EASE_OUT }}
            className="hidden whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:block"
            aria-live="polite"
          >
            {total === 1 ? "1 resultado" : `${total.toLocaleString("es-MX")} resultados`}
          </motion.span>
        </AnimatePresence>
      ) : null}
      <button
        type="submit"
        className="group/cta inline-flex h-11 items-center gap-2.5 rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] active:scale-[0.98]"
      >
        Buscar
        <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/cta:translate-x-0.5 group-hover/cta:scale-105">
          <ArrowRight aria-hidden className="size-3.5" strokeWidth={2.25} />
        </span>
      </button>
    </form>
  );
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <motion.li
      layout
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.85 }}
      transition={{ duration: 0.25, ease: EASE_OUT }}
      className="flex h-7 items-center gap-1 rounded-full bg-foreground pl-3 pr-1 text-xs font-medium text-background"
    >
      {label}
      <button type="button" aria-label={`Quitar ${label}`} onClick={onRemove} className="grid size-5 place-items-center rounded-full text-background/70 transition-colors hover:bg-background/15 hover:text-background">
        <X aria-hidden className="size-3" />
      </button>
    </motion.li>
  );
}

function Suggestions({ saved, onPick, onForget }: { saved: string[]; onPick: (q: string) => void; onForget: (q: string) => void }) {
  return (
    <div className="mt-4 space-y-3">
      {saved.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs font-medium text-muted-foreground">Guardadas</span>
          {saved.map((q) => (
            <span key={q} className="flex h-8 items-center rounded-full bg-background pl-3 pr-1 text-xs font-medium shadow-[0_0_0_1px_rgb(25_25_25/0.08)]">
              <button type="button" onClick={() => onPick(q)} className="max-w-[28ch] truncate font-mono">
                {q}
              </button>
              <button type="button" aria-label={`Olvidar ${q}`} onClick={() => onForget(q)} className="ml-1 grid size-6 place-items-center rounded-full text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground">
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-medium text-muted-foreground">Prueba</span>
        {EXAMPLES.map((e) => (
          <button
            key={e.q}
            type="button"
            onClick={() => onPick(e.q)}
            className="h-8 rounded-full bg-foreground/[0.05] px-3 text-xs font-medium transition-colors hover:bg-foreground/[0.1]"
          >
            {e.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Facetas

function FacetsPanel({ q, facets, loading, onChange }: { q: string; facets: SearchFacets | undefined; loading: boolean; onChange: (q: string) => void }) {
  return (
    <motion.aside
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: EASE_OUT, delay: 0.08 }}
      aria-label="Filtros"
      className="rounded-[2rem] bg-foreground/[0.03] p-1.5 shadow-[0_0_0_1px_rgb(25_25_25/0.05)] lg:sticky lg:top-24"
    >
      <div className="divide-y divide-border/70 rounded-[calc(2rem-0.375rem)] bg-background px-4 py-1 shadow-[0_1px_2px_rgb(25_25_25/0.04)]">
        {loading && !facets ? (
          <div className="space-y-3 py-5" aria-busy="true" aria-label="Cargando filtros">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        ) : facets ? (
          <>
            <FacetGroup
              title="Estado"
              items={facets.estado}
              isOn={(v) => hasListValue(q, "estado", v)}
              onToggle={(v) => onChange(toggleListValue(q, "estado", v))}
            />
            {facets.metodo.length ? (
              <FacetGroup
                title="Tipo de firma"
                items={facets.metodo}
                isOn={(v) => hasListValue(q, "metodo", v)}
                onToggle={(v) => onChange(toggleListValue(q, "metodo", v))}
              />
            ) : null}
            <Histogram q={q} months={facets.firmado} onChange={onChange} />
            {facets.firmantes.length ? (
              <FacetGroup
                title="Firmante"
                items={facets.firmantes}
                isOn={(v) => criterionValue(q, "firmante").toLowerCase() === v.toLowerCase()}
                onToggle={(v, on) => onChange(setCriterion(q, "firmante", on ? "" : v))}
              />
            ) : null}
          </>
        ) : (
          <p className="py-5 text-sm text-muted-foreground">No pudimos cargar los filtros.</p>
        )}
      </div>
    </motion.aside>
  );
}

function FacetGroup({ title, items, isOn, onToggle }: { title: string; items: FacetCount[]; isOn: (valor: string) => boolean; onToggle: (valor: string, on: boolean) => void }) {
  // Lo que no tiene resultados y no está elegido no aporta: se oculta para que la lista se lea de un vistazo.
  const shown = items.filter((i) => i.n > 0 || isOn(i.valor));
  if (!shown.length) return null;
  return (
    <div role="group" aria-label={title} className="py-4">
      <p aria-hidden className="mb-2 text-xs font-medium text-muted-foreground">
        {title}
      </p>
      <ul className="space-y-0.5">
        {shown.map((item) => {
          const on = isOn(item.valor);
          return (
            <li key={item.valor}>
              <label className="group/facet flex cursor-pointer items-center gap-3 rounded-lg px-1.5 py-1.5 text-sm transition-colors hover:bg-foreground/[0.04]">
                <input type="checkbox" checked={on} onChange={() => onToggle(item.valor, on)} className="peer sr-only" />
                <span
                  aria-hidden
                  className={cn(
                    "grid size-[18px] shrink-0 place-items-center rounded-[5px] transition-[background-color,box-shadow] duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1",
                    on ? "bg-foreground text-primary" : "bg-background shadow-[inset_0_0_0_1.5px_rgb(25_25_25/0.18)] group-hover/facet:shadow-[inset_0_0_0_1.5px_rgb(25_25_25/0.35)]",
                  )}
                >
                  <AnimatePresence initial={false}>
                    {on ? (
                      <motion.span initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.4, opacity: 0 }} transition={{ duration: 0.2, ease: EASE_OUT }}>
                        <Check className="size-3" strokeWidth={3} />
                      </motion.span>
                    ) : null}
                  </AnimatePresence>
                </span>
                <span className={cn("min-w-0 flex-1 truncate", on && "font-medium")}>{item.etiqueta}</span>
                <Count n={item.n} />
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Count({ n }: { n: number }) {
  return (
    <span className="relative inline-flex min-w-6 justify-end overflow-hidden text-xs tabular-nums text-muted-foreground">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={n} initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -8, opacity: 0 }} transition={{ duration: 0.28, ease: EASE_OUT }}>
          {n.toLocaleString("es-MX")}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Meses elegidos en `firmado:` (un mes, un rango de meses o un año); cualquier otro valor no marca barras. */
function selectedMonths(value: string, months: string[]): Set<string> {
  if (/^\d{4}-\d{2}$/.test(value)) return new Set([value]);
  if (/^\d{4}$/.test(value)) return new Set(months.filter((m) => m.startsWith(`${value}-`)));
  const range = value.match(/^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/);
  const [, from = "", to = ""] = range ?? [];
  if (range) return new Set(months.filter((m) => m >= from && m <= to));
  return new Set();
}

function Histogram({ q, months, onChange }: { q: string; months: SearchFacets["firmado"]; onChange: (q: string) => void }) {
  const reduce = useReducedMotion();
  const value = criterionValue(q, "firmado");
  const picked = selectedMonths(value, months.map((m) => m.mes));
  const max = Math.max(1, ...months.map((m) => m.n));
  const pickedList = months.filter((m) => picked.has(m.mes));
  const label = (mes: string | undefined) => (mes ? clean(monthShort.format(monthDate(mes))) : "");
  const firstPicked = pickedList.at(0)?.mes;
  const lastPicked = pickedList.at(-1)?.mes;
  const caption = !firstPicked ? null : firstPicked === lastPicked ? label(firstPicked) : `${label(firstPicked)} a ${label(lastPicked)}`;

  function pick(mes: string, extend: boolean) {
    const single = /^\d{4}-\d{2}$/.test(value) ? value : null;
    if (extend && single && single !== mes) {
      const [a, b] = [single, mes].sort();
      onChange(setCriterion(q, "firmado", `${a}..${b}`));
    } else if (picked.size === 1 && picked.has(mes)) {
      onChange(setCriterion(q, "firmado", ""));
    } else {
      onChange(setCriterion(q, "firmado", mes));
    }
  }

  return (
    <div className="py-4">
      <div className="mb-3 flex items-baseline justify-between">
        <p className="text-xs font-medium text-muted-foreground" id="hist-h">
          Firmado
        </p>
        {value ? (
          <button type="button" onClick={() => onChange(setCriterion(q, "firmado", ""))} className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Quitar
          </button>
        ) : null}
      </div>
      <ul className="flex h-16 items-end gap-1" aria-labelledby="hist-h">
        {months.map((m, i) => {
          const on = picked.has(m.mes);
          const h = m.n === 0 ? 6 : Math.max(14, Math.round((m.n / max) * 100));
          return (
            <li key={m.mes} className="flex h-full flex-1 items-end">
              <button
                type="button"
                onClick={(e) => pick(m.mes, e.shiftKey)}
                aria-pressed={on}
                aria-label={`${monthLong.format(monthDate(m.mes))}: ${m.n === 1 ? "1 documento firmado" : `${m.n} documentos firmados`}`}
                title={`${clean(monthShort.format(monthDate(m.mes)))}: ${m.n}`}
                className="group/bar flex h-full w-full items-end rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <motion.span
                  initial={reduce ? false : { scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ duration: 0.6, ease: EASE_OUT, delay: reduce ? 0 : 0.15 + i * 0.03 }}
                  style={{ height: `${h}%`, transformOrigin: "bottom" }}
                  className={cn(
                    "block w-full rounded-[4px] transition-colors duration-200",
                    on ? "bg-primary" : picked.size ? "bg-foreground/[0.09] group-hover/bar:bg-foreground/25" : "bg-foreground/[0.14] group-hover/bar:bg-foreground/35",
                  )}
                />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex justify-between text-[11px] text-muted-foreground">
        <span>{label(months.at(0)?.mes)}</span>
        {caption ? <span className="font-medium text-foreground">{caption}</span> : null}
        <span>{label(months.at(-1)?.mes)}</span>
      </div>
      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">Toca un mes; con Mayús eliges un rango.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Resultados

const STATUS_TAG: Record<string, { label: string; tone: "neutral" | "good" | "bad" }> = {
  COMPLETADA: { label: "Firmado", tone: "good" },
  EN_FIRMA: { label: "En firma", tone: "neutral" },
  PENDIENTE: { label: "En firma", tone: "neutral" },
  RECHAZADA: { label: "Rechazado", tone: "bad" },
  CANCELADA: { label: "Cancelado", tone: "neutral" },
  EXPIRADA: { label: "Vencido", tone: "bad" },
};

/** La fecha que importa: cuándo se terminó de firmar, si ya se firmó; si no, cuándo se envió o se subió. */
function keyDate(doc: SearchDocument): string {
  const r = doc.solicitud;
  if (r?.estado === "COMPLETADA") {
    const last = r.firmantes.map((f) => f.firmo).filter((f): f is string => Boolean(f)).sort().at(-1);
    if (last) return last;
  }
  return r?.enviada ?? doc.creado;
}

function Results({ docs }: { docs: SearchDocument[] }) {
  const reduce = useReducedMotion();
  const thisYear = new Date().getFullYear();
  return (
    <section aria-label="Documentos">
      <div aria-hidden className="hidden grid-cols-[minmax(0,1fr)_minmax(0,220px)_96px_112px] gap-6 px-4 pb-2 text-xs font-medium text-muted-foreground md:grid">
        <span>Documento</span>
        <span>Firmantes</span>
        <span>Fecha</span>
        <span>Estado</span>
      </div>
      <ul className="divide-y divide-border/70">
        {docs.map((doc, i) => {
          const r = doc.solicitud;
          const tag = r ? (STATUS_TAG[r.estado] ?? { label: r.estado, tone: "neutral" as const }) : { label: "Sin enviar", tone: "neutral" as const };
          const when = new Date(keyDate(doc));
          const signers = r?.firmantes.map((f) => f.nombre).join(", ") ?? "";
          const meta = [r?.folio, doc.expediente.titulo && doc.expediente.titulo !== doc.nombre ? doc.expediente.titulo : null, doc.esAnexo ? "anexo" : null].filter(Boolean).join("  ");
          return (
            <motion.li
              key={doc.id}
              initial={reduce ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, ease: EASE_OUT, delay: Math.min(i, 12) * 0.035 }}
              className="group/row relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 rounded-2xl px-4 py-4 transition-colors hover:bg-background md:gap-y-2 md:grid-cols-[minmax(0,1fr)_minmax(0,220px)_96px_112px] md:items-center"
            >
              <div className="col-span-2 min-w-0 md:col-span-1">
                <Link
                  href={`/documents/${doc.id}` as Route}
                  className="font-medium outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
                >
                  {doc.nombre}
                </Link>
                {meta ? <p className="mt-0.5 truncate font-mono text-xs tracking-[0.02em] text-muted-foreground">{meta}</p> : null}
              </div>
              {signers ? <p className="col-span-2 truncate text-sm text-muted-foreground md:col-span-1">{signers}</p> : <span aria-hidden className="hidden md:block" />}
              <p className="self-center text-sm tabular-nums">
                <time dateTime={when.toISOString()}>{when.getFullYear() === thisYear ? clean(shortDate.format(when)) : longDate.format(when)}</time>
              </p>
              <div>
                <Tag tone={tag.tone}>{tag.label}</Tag>
              </div>
            </motion.li>
          );
        })}
      </ul>
    </section>
  );
}

function ResultsSkeleton() {
  return (
    <div className="space-y-1" aria-busy="true" aria-label="Buscando">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="grid gap-6 px-4 py-4 md:grid-cols-[minmax(0,1fr)_220px_96px_112px]">
          <div className="space-y-2">
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </div>
          <Skeleton className="hidden h-4 md:block" />
          <Skeleton className="hidden h-4 md:block" />
          <Skeleton className="hidden h-6 rounded-full md:block" />
        </div>
      ))}
    </div>
  );
}

function People({ people }: { people: SearchResult["personas"] }) {
  return (
    <section aria-labelledby="people-h" className="mt-6">
      <h2 id="people-h" className="mb-2 text-xs font-medium text-muted-foreground">
        Personas
      </h2>
      <ul className="flex flex-wrap gap-2">
        {people.map((p) => {
          const href = p.tipo === "alta" ? `/onboarding/${p.id}` : `/buscar?q=${encodeURIComponent(`firmante:${/\s/.test(p.id) ? `"${p.id}"` : p.id}`)}`;
          return (
            <li key={`${p.tipo}-${p.id}`}>
              <Link
                href={href as Route}
                className="flex h-9 items-center gap-2 rounded-full bg-background pl-3 pr-4 text-sm shadow-[0_0_0_1px_rgb(25_25_25/0.08)] transition-[box-shadow,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:shadow-[0_0_0_1px_rgb(25_25_25/0.14),0_6px_16px_-10px_rgb(25_25_25/0.35)]"
              >
                {p.tipo === "alta" ? <UserPlus aria-hidden className="size-4 text-muted-foreground" /> : <Users aria-hidden className="size-4 text-muted-foreground" />}
                <span className="font-medium">{p.nombre}</span>
                {p.correo ? <span className="hidden text-muted-foreground sm:inline">{p.correo}</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Syntax() {
  return (
    <details className="group/syntax mt-10 rounded-2xl px-4 py-3 text-sm open:bg-foreground/[0.03]">
      <summary className="cursor-pointer list-none font-medium text-muted-foreground transition-colors hover:text-foreground">Cómo escribir criterios a mano</summary>
      <ul className="mt-3 space-y-1.5 text-muted-foreground">
        <li>
          <code className="font-mono text-foreground">estado:</code> pendiente, en-firma, completada, rechazada, expirada, sin-enviar (varios separados por coma)
        </li>
        <li>
          <code className="font-mono text-foreground">firmante:</code>, <code className="font-mono text-foreground">emisor:</code>, <code className="font-mono text-foreground">expediente:</code>,{" "}
          <code className="font-mono text-foreground">metodo:</code>, <code className="font-mono text-foreground">proceso:</code> (usa comillas si hay espacios)
        </li>
        <li>
          <code className="font-mono text-foreground">firmado:</code>, <code className="font-mono text-foreground">enviado:</code>, <code className="font-mono text-foreground">creado:</code>,{" "}
          <code className="font-mono text-foreground">vence:</code> con 2026, 2026-03, 2026-03-10, 2026-S11, 2026-03-01..2026-03-15, hoy, esta-semana, mes-pasado o 30d
        </li>
        <li>Lo que no lleva etiqueta se busca en el nombre, el expediente, quién envía y los firmantes.</li>
      </ul>
    </details>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Búsquedas guardadas: viven en este navegador, por empresa y persona (no viajan al servidor).

interface SavedSearch {
  q: string;
  at: string;
}

const EMPTY: SavedSearch[] = [];
const savedListeners = new Set<() => void>();
const savedCache = new Map<string, { raw: string | null; items: SavedSearch[] }>();

function readSaved(key: string): SavedSearch[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return EMPTY;
  }
  const hit = savedCache.get(key);
  if (hit && hit.raw === raw) return hit.items;
  let items: SavedSearch[] = EMPTY;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) items = parsed.filter((s): s is SavedSearch => typeof (s as SavedSearch)?.q === "string");
  } catch {
    items = EMPTY;
  }
  savedCache.set(key, { raw, items });
  return items;
}

function subscribeSaved(cb: () => void) {
  savedListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    savedListeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

function useSavedSearches(scope: string) {
  const key = `prestige:busquedas:${scope}`;
  const items = useSyncExternalStore(subscribeSaved, () => readSaved(key), () => EMPTY);
  const write = (next: SavedSearch[]) => {
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Sin almacenamiento (modo privado estricto): no se guarda.
    }
    savedListeners.forEach((cb) => cb());
  };
  return {
    items,
    add: (q: string) => write([{ q, at: new Date().toISOString() }, ...items.filter((s) => s.q !== q)].slice(0, 8)),
    remove: (q: string) => write(items.filter((s) => s.q !== q)),
  };
}
