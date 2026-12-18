"use client";

import Link from "next/link";
import type { Route } from "next";
import { Suspense, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CircleAlert, FileText, Search, UserPlus, Users, X } from "lucide-react";

import { EnvelopeState } from "@/components/inbox/envelope-state";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/libs/utils";
import {
  DATE_FIELD_OPTIONS,
  METHOD_OPTIONS,
  PERIOD_PRESETS,
  STATUS_OPTIONS,
  criterionValue,
  rangeValue,
  removeCriterion,
  searchAll,
  setCriterion,
  weekValue,
  type SearchDocument,
  type SearchResult,
} from "@/services/search-service";
import { useSession } from "@/store/session-store";

const EXAMPLES = [
  { q: "firmado:este-año", label: "Todo lo firmado este año" },
  { q: "firmado:semana-pasada", label: "Lo firmado la semana pasada" },
  { q: "estado:pendiente vence:esta-semana", label: "Pendientes que vencen esta semana" },
  { q: "estado:sin-enviar", label: "Documentos sin enviar" },
];

const dateFmt = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Mexico_City" });
const fmt = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : "");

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

  function apply(q: string) {
    const next = q.replace(/\s+/g, " ").trim();
    router.replace((next ? `${pathname}?q=${encodeURIComponent(next)}` : pathname) as Route, { scroll: false });
  }

  const results = useInfiniteQuery({
    queryKey: ["search", tenantId, signerId, applied],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => searchAll(applied, { cursor: pageParam, limit: 25, signal }),
    getNextPageParam: (page) => page.siguiente ?? undefined,
    enabled: Boolean(tenantId && signerId && applied),
    gcTime: 0,
  });

  const first: SearchResult | undefined = results.data?.pages[0];
  const docs = useMemo(() => results.data?.pages.flatMap((p) => p.documentos) ?? [], [results.data]);

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Buscar"
        description="Encuentra documentos y personas por texto, estado, firmante, quién envía, expediente o fechas. Solo ves lo que tu cuenta puede ver."
      />

      {/* La URL manda: si cambia (atrás/adelante, enlace del asistente o de la paleta), el cuadro se rehace con ella. */}
      <SearchBox key={applied} initial={applied} onSubmit={apply} />

      <Filters q={applied} onChange={apply} />

      {first && (first.criterios.length > 0 || first.texto.length > 0) ? (
        <ul className="mb-4 flex flex-wrap items-center gap-2" aria-label="Criterios aplicados">
          {first.texto.map((w) => (
            <li key={`t-${w}`} className="rounded-full border border-border px-3 py-1 text-sm">
              «{w}»
            </li>
          ))}
          {first.criterios.map((c) => (
            <li key={`${c.campo}-${c.valor}`} className="flex items-center gap-1 rounded-full border border-border bg-muted/60 py-1 pl-3 pr-1 text-sm">
              {c.etiqueta}
              <button
                type="button"
                aria-label={`Quitar ${c.etiqueta}`}
                onClick={() => apply(removeCriterion(applied, c.campo, c.valor))}
                className="rounded-full p-1 text-muted-foreground hover:bg-background hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {first?.avisos.length ? (
        <div role="status" className="mb-4 flex gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <ul className="space-y-1">
            {first.avisos.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {!applied ? (
        <Help onPick={apply} />
      ) : results.isLoading ? (
        <div className="divide-y divide-border rounded-lg border border-border" aria-busy="true" aria-label="Buscando">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2 px-4 py-4">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          ))}
        </div>
      ) : results.isError ? (
        <div role="alert" className="rounded-lg border border-border p-6">
          <p className="font-medium">No pudimos buscar.</p>
          <p className="mt-1 text-sm text-muted-foreground">Revisa tu conexión e inténtalo de nuevo.</p>
          <Button className="mt-4" variant="secondary" onClick={() => void results.refetch()}>
            Reintentar
          </Button>
        </div>
      ) : (
        <>
          {first && first.personas.length > 0 ? <People people={first.personas} /> : null}
          {docs.length === 0 ? (
            <EmptyState
              icon={<Search />}
              title="Sin resultados"
              description="Ningún documento que puedas ver cumple todos los criterios. Quita alguno o amplía el periodo."
              action={
                <Button variant="outline" onClick={() => apply("")}>
                  Limpiar búsqueda
                </Button>
              }
            />
          ) : (
            <section aria-labelledby="docs-h">
              <h2 id="docs-h" className="mb-2 text-sm font-medium text-muted-foreground">
                Documentos{results.hasNextPage ? " (los más recientes primero)" : ` · ${docs.length}`}
              </h2>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
                {docs.map((d) => (
                  <DocRow key={d.id} doc={d} />
                ))}
              </ul>
              {results.hasNextPage ? (
                <div className="mt-4 flex justify-center">
                  <Button variant="outline" onClick={() => void results.fetchNextPage()} disabled={results.isFetchingNextPage}>
                    {results.isFetchingNextPage ? "Cargando…" : "Cargar más"}
                  </Button>
                </div>
              ) : null}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function SearchBox({ initial, onSubmit }: { initial: string; onSubmit: (q: string) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <form
      role="search"
      className="mb-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(draft);
      }}
    >
      <label htmlFor="q" className="sr-only">
        Buscar
      </label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="q"
            type="search"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder='Ej.: contrato firmado:2026 firmante:"Olga Ruiz"'
            className="h-12 pl-10 text-base"
            autoFocus={!initial}
            spellCheck={false}
          />
        </div>
        <Button type="submit" className="h-12 px-6">
          Buscar
        </Button>
      </div>
    </form>
  );
}

/** Filtros rápidos: cada uno reescribe SOLO su criterio dentro del texto, que sigue siendo editable a mano. */
function Filters({ q, onChange }: { q: string; onChange: (q: string) => void }) {
  const [dateField, setDateField] = useState<string>("firmado");
  const [mode, setMode] = useState<"preset" | "range" | "week">("preset");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const currentDate = criterionValue(q, dateField);

  const fieldCls = "flex min-w-40 flex-1 flex-col gap-1.5 text-sm font-medium";
  return (
    <fieldset className="mb-6 rounded-lg border border-border p-4">
      <legend className="px-1 text-sm font-medium">Filtros</legend>
      <div className="flex flex-wrap gap-3">
        <div className={fieldCls}>
          <label htmlFor="f-estado">Estado</label>
          <Select id="f-estado" value={criterionValue(q, "estado")} onChange={(e) => onChange(setCriterion(q, "estado", e.target.value))}>
            <option value="">Cualquiera</option>
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <div className={fieldCls}>
          <label htmlFor="f-metodo">Tipo de firma</label>
          <Select id="f-metodo" value={criterionValue(q, "metodo")} onChange={(e) => onChange(setCriterion(q, "metodo", e.target.value))}>
            <option value="">Cualquiera</option>
            {METHOD_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        {(
          [
            ["Firmante", "firmante"],
            ["Envía", "emisor"],
            ["Expediente", "expediente"],
          ] as const
        ).map(([label, campo]) => (
          <TextFilter key={`${campo}:${criterionValue(q, campo)}`} label={label} campo={campo} q={q} onChange={onChange} className={fieldCls} />
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="flex min-w-36 flex-col gap-1.5 text-sm font-medium">
          <label htmlFor="f-fecha">Fecha</label>
          <Select id="f-fecha" value={dateField} onChange={(e) => setDateField(e.target.value)}>
            {DATE_FIELD_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex min-w-36 flex-col gap-1.5 text-sm font-medium">
          <label htmlFor="f-periodo">Periodo</label>
          <Select id="f-periodo" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="preset">Reciente</option>
            <option value="week">Una semana</option>
            <option value="range">Entre dos fechas</option>
          </Select>
        </div>
        {mode === "preset" ? (
          <div className="flex min-w-44 flex-col gap-1.5 text-sm font-medium">
            <label htmlFor="f-cuando">Cuándo</label>
            <Select id="f-cuando" value={currentDate} onChange={(e) => onChange(setCriterion(q, dateField, e.target.value))}>
              <option value="">Cualquier fecha</option>
              {currentDate && !PERIOD_PRESETS.some((p) => p.value === currentDate) ? <option value={currentDate}>{currentDate}</option> : null}
              {PERIOD_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
        ) : mode === "week" ? (
          <label className="flex min-w-44 flex-col gap-1.5 text-sm font-medium">
            Semana
            <Input type="week" onChange={(e) => onChange(setCriterion(q, dateField, weekValue(e.target.value)))} />
          </label>
        ) : (
          <>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Desde
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Hasta (incluido)
              <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </label>
            <Button type="button" variant="outline" onClick={() => onChange(setCriterion(q, dateField, rangeValue(from, to)))} disabled={!from && !to}>
              Aplicar fechas
            </Button>
          </>
        )}
      </div>
    </fieldset>
  );
}

function TextFilter({ label, campo, q, onChange, className }: { label: string; campo: string; q: string; onChange: (q: string) => void; className: string }) {
  const current = criterionValue(q, campo);
  const [value, setValue] = useState(current);
  return (
    <label className={className}>
      {label}
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value !== current && onChange(setCriterion(q, campo, value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onChange(setCriterion(q, campo, value));
          }
        }}
        placeholder="Nombre o parte"
      />
    </label>
  );
}

function DocRow({ doc }: { doc: SearchDocument }) {
  const r = doc.solicitud;
  const signed = r?.firmantes.filter((f) => f.firmo) ?? [];
  return (
    <li className="px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <Link href={`/documents/${doc.id}` as Route} className="text-base font-medium underline-offset-4 hover:underline">
            {doc.nombre}
          </Link>
          <p className="text-sm text-muted-foreground">
            {doc.expediente.titulo && doc.expediente.titulo !== doc.nombre ? `${doc.expediente.titulo} · ` : ""}
            Creado el {fmt(doc.creado)}
            {doc.esAnexo ? " · anexo" : ""}
          </p>
          {r ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {r.folio ? <span className="font-mono text-xs tracking-[0.08em]">{r.folio} · </span> : null}
              {r.envia ? `Envió ${r.envia} el ${fmt(r.enviada)}` : `Enviado el ${fmt(r.enviada)}`}
              {signed.length ? ` · firmó ${signed.map((f) => `${f.nombre} (${fmt(f.firmo)})`).join(", ")}` : ""}
              {doc.solicitudes > 1 ? ` · ${doc.solicitudes} envíos` : ""}
            </p>
          ) : null}
        </div>
        <div className="flex items-center">{r ? <EnvelopeState status={r.estado} /> : <span className="text-sm text-muted-foreground">Sin enviar</span>}</div>
      </div>
    </li>
  );
}

function People({ people }: { people: SearchResult["personas"] }) {
  return (
    <section aria-labelledby="people-h" className="mb-6">
      <h2 id="people-h" className="mb-2 text-sm font-medium text-muted-foreground">
        Personas
      </h2>
      <ul className="flex flex-wrap gap-2">
        {people.map((p) => {
          const body = (
            <>
              {p.tipo === "alta" ? <UserPlus aria-hidden className="size-4" /> : <Users aria-hidden className="size-4" />}
              <span className="font-medium">{p.nombre}</span>
              {p.correo ? <span className="text-muted-foreground">{p.correo}</span> : null}
            </>
          );
          const cls = "flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm";
          return (
            <li key={`${p.tipo}-${p.id}`}>
              {p.tipo === "alta" ? (
                <Link href={`/onboarding/${p.id}` as Route} className={cn(cls, "hover:bg-muted")}>
                  {body}
                </Link>
              ) : (
                <Link href={`/buscar?q=${encodeURIComponent(`firmante:${/\s/.test(p.id) ? `"${p.id}"` : p.id}`)}` as Route} className={cn(cls, "hover:bg-muted")}>
                  {body}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Help({ onPick }: { onPick: (q: string) => void }) {
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <section aria-labelledby="ej-h">
        <h2 id="ej-h" className="mb-2 text-sm font-medium">
          Prueba
        </h2>
        <ul className="space-y-1">
          {EXAMPLES.map((e) => (
            <li key={e.q}>
              <button type="button" className="group flex items-start gap-2 py-1 text-left text-sm" onClick={() => onPick(e.q)}>
                <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="flex flex-col">
                  <span className="underline-offset-4 group-hover:underline">{e.label}</span>
                  <code className="text-xs text-muted-foreground">{e.q}</code>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="sint-h" className="text-sm">
        <h2 id="sint-h" className="mb-2 font-medium">
          Cómo escribir criterios
        </h2>
        <ul className="space-y-1 text-muted-foreground">
          <li>
            <code>estado:</code> pendiente, en-firma, completada, rechazada, expirada, sin-enviar
          </li>
          <li>
            <code>firmante:</code>, <code>emisor:</code>, <code>expediente:</code>, <code>metodo:</code>, <code>proceso:</code> (usa comillas si hay espacios)
          </li>
          <li>
            <code>firmado:</code>, <code>enviado:</code>, <code>creado:</code>, <code>vence:</code> con 2026, 2026-03, 2026-03-10, 2026-S11 (semana), 2026-03-01..2026-03-15,
            hoy, esta-semana, mes-pasado o 30d
          </li>
          <li>Lo que no lleva etiqueta se busca en el nombre, el expediente, quién envía y los firmantes.</li>
        </ul>
      </section>
    </div>
  );
}
