"use client";
import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, Check, GitBranch, MoreHorizontal, Search } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { TallerSubnav } from "@/components/layout/taller-subnav";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { PillCta, Tag } from "@/components/ui/pill-cta";
import { Skeleton } from "@/components/ui/skeleton";
import { buildFlowCards, faceFor, formatsLabel, mostUsedKey, type FlowCardRow } from "@/libs/flow-cards";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { useSession } from "@/store/session-store";
import { fetchFlowDefinitions, fetchFormats } from "@/services/formats-service";

type Filter = "all" | "published" | "draft";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "published", label: "Publicados" },
  { value: "draft", label: "Por publicar" },
];
const editHref = (key: string) => `/process?process=${encodeURIComponent(key)}&tab=constructor`;
const formatsHref = (key: string) => `/formatos?flow=${encodeURIComponent(key)}`;

/** Anillo del plazo: se llena en proporción a una semana (168 h) y dice las horas al centro. */
function SlaRing({ hours, dark, delay }: { hours: number; dark: boolean; delay: number }) {
  const reduce = useReducedMotion();
  const fill = Math.max(0.08, Math.min(1, hours / 168));
  return (
    <span className="relative grid size-12 shrink-0 place-items-center" title={`Plazo de ${hours} horas`}>
      <svg viewBox="0 0 48 48" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="24" cy="24" r="20" fill="none" strokeWidth="4" className={dark ? "stroke-white/10" : "stroke-foreground/[0.07]"} />
        <motion.circle
          cx="24"
          cy="24"
          r="20"
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          className="stroke-primary"
          initial={reduce ? false : { pathLength: 0 }}
          animate={{ pathLength: fill }}
          transition={{ duration: 1.1, delay: delay + 0.25, ease: EASE_OUT }}
        />
      </svg>
      <span className="relative text-[13px] font-semibold tabular-nums">{hours}h</span>
      <span className="sr-only">Plazo de {hours} horas</span>
    </span>
  );
}

function Faces({ row, dark }: { row: FlowCardRow; dark: boolean }) {
  const faces = row.latest.flow!.steps.map((s) => faceFor(s.who));
  const shown = faces.slice(0, 4);
  return (
    <ul className="flex -space-x-1.5" aria-label={`Quién lo recorre: ${faces.map((f) => f.label).join(", ") || "sin pasos"}`}>
      {shown.map((f, i) => (
        <li
          key={i}
          title={f.label}
          className={cn(
            "grid size-8 place-items-center rounded-full text-[10px] font-semibold ring-2 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/card:translate-x-[calc(var(--i)*2px)]",
            dark ? "ring-foreground" : "ring-background",
            f.tone === "person" && (dark ? "bg-[#e9ecef] text-foreground" : "bg-[#eef0ea] text-foreground"),
            f.tone === "initiator" && "bg-primary text-primary-foreground",
            f.tone === "table" && (dark ? "bg-white/15 text-white" : "bg-foreground text-background"),
            f.tone === "ask" && (dark ? "bg-white/10 text-white/80" : "bg-foreground/[0.06] text-muted-foreground"),
          )}
          style={{ ["--i" as string]: i }}
        >
          {f.initials}
        </li>
      ))}
      {faces.length > shown.length ? (
        <li className={cn("grid size-8 place-items-center rounded-full text-[10px] font-semibold ring-2", dark ? "bg-white/10 text-white ring-foreground" : "bg-foreground/[0.06] ring-background")}>
          +{faces.length - shown.length}
        </li>
      ) : null}
    </ul>
  );
}

function FlowCard({ row, featured, index }: { row: FlowCardRow; featured: boolean; index: number }) {
  const reduce = useReducedMotion();
  const flow = row.latest.flow!;
  const steps = flow.steps.length;
  const status = !row.published ? (
    <Tag className={featured ? "bg-white/10 text-white/80" : undefined}>Borrador</Tag>
  ) : row.pending ? (
    <Tag tone="dark" className={featured ? "bg-white text-foreground" : undefined}>
      Con cambios sin publicar
    </Tag>
  ) : (
    <Tag tone="good">
      <Check className="mr-1 size-3" strokeWidth={2.5} aria-hidden />
      {featured ? "Publicado, el más usado" : "Publicado"}
    </Tag>
  );
  const primary = row.published ? formatsHref(row.key) : editHref(row.key);
  return (
    <motion.li
      initial={reduce ? false : { opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: Math.min(index, 8) * 0.06, ease: EASE_OUT }}
      className={cn(
        "group/card relative flex min-h-[15rem] flex-col rounded-[1.75rem] p-6 transition-[transform,box-shadow] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-1",
        featured ? "bg-foreground text-background shadow-[0_24px_48px_-28px_rgb(25_25_25/0.7)]" : "bg-background shadow-card hover:shadow-lift",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        {status}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Más acciones de ${row.latest.name}`}
              className={cn(
                "relative z-10 -mr-2 -mt-1 grid size-8 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                featured ? "text-white/70 hover:bg-white/10" : "text-muted-foreground hover:bg-foreground/[0.06]",
              )}
            >
              <MoreHorizontal className="size-4" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {row.published ? (
              <DropdownMenuItem asChild>
                <Link href={formatsHref(row.key) as never}>Usar la versión publicada</Link>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem asChild>
              <Link href={editHref(row.key) as never}>{row.published && !row.pending ? "Editar pasos" : "Revisar y publicar"}</Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <h2 className="mt-4 text-[22px] font-medium leading-tight tracking-[-0.01em]">
        <Link href={primary as never} className="outline-none after:absolute after:inset-0 after:rounded-[1.75rem] focus-visible:after:ring-2 focus-visible:after:ring-ring">
          {row.latest.name}
        </Link>
      </h2>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Faces row={row} dark={featured} />
        <span className={cn("text-sm", featured ? "text-white/60" : "text-muted-foreground")}>
          {steps === 1 ? "1 paso" : `${steps} pasos`} · {flow.order === "SECUENCIAL" ? "Uno tras otro" : "A la vez"}
        </span>
      </div>
      {row.latest.description ? (
        <p className={cn("mt-3 line-clamp-2 text-sm leading-relaxed", featured ? "text-white/60" : "text-muted-foreground")}>{row.latest.description}</p>
      ) : null}
      <div className={cn("mt-auto flex items-center justify-between gap-3 border-t pt-4", featured ? "border-white/10" : "border-border")}>
        <span className={cn("flex items-center gap-1.5 text-sm", featured ? "text-white/70" : "text-muted-foreground")}>
          {formatsLabel(row.formats)}
          <ArrowRight className="size-3.5 -translate-x-1 opacity-0 transition-[opacity,transform] duration-300 group-hover/card:translate-x-0 group-hover/card:opacity-100" aria-hidden />
        </span>
        <SlaRing hours={flow.slaHours} dark={featured} delay={Math.min(index, 8) * 0.06} />
      </div>
    </motion.li>
  );
}

function FlowLibrary() {
  const reduce = useReducedMotion();
  const { roles, tenantId } = useSession();
  const selected = useSearchParams().get("process");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const admin = roles.includes("admin");
  const defs = useQuery({ queryKey: ["flows"], queryFn: () => fetchFlowDefinitions(), enabled: admin });
  // El conteo de formatos es un extra: si falla, las tarjetas se muestran igual sin él.
  const formats = useQuery({ queryKey: ["formats", "all"], queryFn: () => fetchFormats(true), enabled: admin });
  const rows = useMemo(() => buildFlowCards(defs.data ?? [], formats.data ?? [], tenantId), [defs.data, formats.data, tenantId]);
  const featured = useMemo(() => mostUsedKey(rows), [rows]);
  const counts = { all: rows.length, published: rows.filter((r) => r.published).length, draft: rows.filter((r) => !r.published).length };
  const q = query.toLocaleLowerCase("es-MX");
  const shown = rows
    .filter((row) => (!selected || row.key === selected) && (filter === "all" || (filter === "published" ? !!row.published : !row.published)) && `${row.latest.name} ${row.latest.description ?? ""}`.toLocaleLowerCase("es-MX").includes(q))
    .sort((a, b) => Number(b.key === featured) - Number(a.key === featured));

  return (
    <AppShell title="Flujos de aprobación">
      <div className="mx-auto w-full min-w-0 max-w-[1280px]">
        <TallerSubnav />
        <motion.header
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="mb-8 mt-6 flex flex-wrap items-end justify-between gap-4"
        >
          <div className="max-w-2xl">
            {selected ? (
              <Link href="/flujos" className="mb-3 inline-block text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                Ver todos los flujos
              </Link>
            ) : null}
            <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">Flujos de aprobación</h1>
            <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">Cada flujo con la gente que lo recorre, cuánto tiene de plazo y cuántos formatos lo usan.</p>
          </div>
          {admin ? <PillCta href="/process?new=1&tab=constructor">Crear flujo</PillCta> : null}
        </motion.header>

        {!admin ? (
          <EmptyState
            icon={<GitBranch />}
            title="Tu administrador prepara los flujos"
            description="Para enviar una solicitud elige un formato: su ruta de aprobación ya está configurada."
            action={
              <Button asChild>
                <Link href={"/formatos" as never}>
                  Elegir formato <ArrowRight />
                </Link>
              </Button>
            }
          />
        ) : (
          <>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div role="tablist" aria-label="Estado del flujo" className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-foreground/[0.05] p-1">
                {FILTERS.map((f) => {
                  const active = filter === f.value;
                  return (
                    <button
                      key={f.value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setFilter(f.value)}
                      className="relative whitespace-nowrap rounded-full px-4 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {active ? (
                        <motion.span layoutId="flujos-filter" transition={{ duration: 0.45, ease: EASE_OUT }} className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_6px_16px_-10px_rgb(25_25_25/0.4)]" />
                      ) : null}
                      <span className={cn("relative", active ? "font-medium" : "text-muted-foreground hover:text-foreground")}>
                        {f.label} <span className={cn("ml-1 text-xs tabular-nums", active ? "text-brand-green-ink" : "")}>{counts[f.value]}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <label className="relative w-full sm:w-80">
                <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Buscar flujo"
                  placeholder="Buscar flujo"
                  className="h-11 w-full rounded-full bg-foreground/[0.05] pl-11 pr-4 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:bg-background focus:ring-2 focus:ring-ring"
                />
              </label>
            </div>

            {defs.isLoading ? (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Cargando los flujos">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-60 rounded-[1.75rem]" />
                ))}
              </div>
            ) : defs.isError ? (
              <div role="alert" className="rounded-[1.75rem] bg-background py-8 text-center shadow-card">
                No pudimos cargar los flujos.{" "}
                <Button variant="link" onClick={() => defs.refetch()}>
                  Reintentar
                </Button>
              </div>
            ) : shown.length === 0 ? (
              <EmptyState
                icon={<GitBranch />}
                title={query || selected ? "No encontramos ese flujo" : "El siguiente paso empieza aquí"}
                description="Construye los pasos en Procesos, revisa los responsables y publica cuando esté listo."
                action={
                  <Button asChild>
                    <Link href="/process">Abrir Procesos</Link>
                  </Button>
                }
              />
            ) : (
              <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {shown.map((row, i) => (
                  <FlowCard key={row.key} row={row} featured={row.key === featured} index={i} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}

export default function FlujosPage() {
  return (
    <Suspense fallback={<div className="p-8">Cargando flujos…</div>}>
      <FlowLibrary />
    </Suspense>
  );
}
