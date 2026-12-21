"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useInfiniteQuery } from "@tanstack/react-query";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { FilePlus2, FileText, Pencil, Search } from "lucide-react";

import { TemplateDrafts } from "@/components/chat/template-drafts";
import { DeleteFormatButton } from "@/components/formats/delete-format-button";
import { AppShell } from "@/components/layout/app-shell";
import { ExpedientesSubnav } from "@/components/layout/expedientes-subnav";
import { FormatStage } from "@/components/formats/format-stage";
import { PillCta, Tag } from "@/components/ui/pill-cta";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/libs/drive";
import { kindLabel } from "@/libs/format-steps";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { useSession } from "@/store/session-store";
import { fetchFormatsPage, type FormatSummary } from "@/services/formats-service";

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function FormatosContent() {
  const { tenantId, signerId } = useSession();
  return <FormatosCatalog key={`${tenantId}:${signerId}`} />;
}

function FormatosCatalog() {
  const { roles, tenantId, signerId } = useSession();
  const isAdmin = roles.includes("admin");
  const flowKey = useSearchParams().get("flow");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);

  const formats = useInfiniteQuery({
    queryKey: ["formats", tenantId, signerId, isAdmin, query, category, flowKey],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchFormatsPage(isAdmin, pageParam),
    getNextPageParam: (last, _pages, previous) => last.nextCursor && last.nextCursor !== previous ? last.nextCursor : undefined,
    // Cambiar filtros comienza de nuevo; no se recupera una cadena antigua de
    // páginas al volver a un filtro ya utilizado.
    gcTime: 0,
  });
  const loaded = useMemo(() => [...new Map((formats.data?.pages.flatMap((page) => page.items) ?? []).map((item) => [item.id, item])).values()], [formats.data]);

  const categories = useMemo(
    () => [...new Set([...loaded.map((f) => f.category), category].filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "es-MX")),
    [loaded, category],
  );
  const shown = useMemo(
    () =>
      loaded.filter(
        (f) => (!flowKey || f.flowKey === flowKey) && (!category || f.category === category) && (!query.trim() || norm(`${f.name} ${f.description ?? ""}`).includes(norm(query.trim()))),
      ),
    [loaded, category, query, flowKey],
  );

  // Borradores primero para quien administra: son lo pendiente de terminar.
  const ordered = useMemo(() => (isAdmin ? [...shown.filter((f) => !f.published), ...shown.filter((f) => f.published)] : shown), [shown, isAdmin]);
  const [picked, setPicked] = useState(0);
  const index = Math.min(picked, Math.max(0, ordered.length - 1));
  const current = ordered[index];
  const reduce = useReducedMotion();
  const filterBy = (next: () => void) => {
    next();
    setPicked(0);
  };

  return (
    <AppShell title="Formatos">
      <div className="mx-auto w-full min-w-0 max-w-6xl">
        <ExpedientesSubnav />
        <motion.header
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="mb-8 mt-6 flex flex-wrap items-end justify-between gap-4"
        >
          <div className="max-w-2xl">
            <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">Formatos</h1>
            <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">Elige la hoja que necesitas, llena tus datos y se envía a quien corresponda.</p>
          </div>
          {isAdmin ? (
            <Button asChild variant="outline" className="rounded-full">
              <Link href={(flowKey ? `/formatos/nuevo?flow=${encodeURIComponent(flowKey)}` : "/formatos/nuevo") as never}>
                <FilePlus2 /> Nuevo formato
              </Link>
            </Button>
          ) : null}
        </motion.header>

        {flowKey ? (
          <section className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-foreground/[0.04] p-5" aria-label="Continuar con el flujo">
            <div>
              <h2 className="font-semibold">Elige el formato que usará este flujo</h2>
              <p className="mt-1 text-sm text-muted-foreground">Abre uno publicado para llenar los datos y enviar. Si aún no hay uno, crea su hoja digital.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className="rounded-full">
                <Link href={"/formatos" as never}>Todos los formatos</Link>
              </Button>
              {isAdmin ? (
                <Button asChild className="rounded-full">
                  <Link href={`/formatos/nuevo?flow=${encodeURIComponent(flowKey)}` as never}>Crear formato con este flujo</Link>
                </Button>
              ) : null}
            </div>
          </section>
        ) : null}

        {isAdmin ? <TemplateDrafts hideWhenEmpty /> : null}

        <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="relative sm:w-72">
            <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-11 rounded-full pl-10" aria-label="Buscar formato" placeholder="Buscar formato" value={query} onChange={(e) => filterBy(() => setQuery(e.target.value))} />
          </div>
          {categories.length > 0 ? (
            <div role="group" aria-label="Categorías" className="flex max-w-full gap-1 self-start overflow-x-auto rounded-full bg-foreground/[0.05] p-1 [scrollbar-width:none]">
              {[null, ...categories].map((c) => (
                <button
                  key={c ?? "todas"}
                  type="button"
                  aria-pressed={category === c}
                  onClick={() => filterBy(() => setCategory(c))}
                  className="relative h-9 shrink-0 whitespace-nowrap rounded-full px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {category === c ? <motion.span layoutId="format-category" transition={{ duration: 0.4, ease: EASE_OUT }} className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_0_0_1px_rgb(25_25_25/0.05)]" /> : null}
                  <span className={cn("relative", category === c ? "font-medium" : "text-muted-foreground hover:text-foreground")}>{c ?? "Todos"}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {formats.isLoading ? (
          <div className="space-y-6" aria-busy="true">
            <Skeleton className="h-[400px] rounded-[2rem] sm:h-[470px]" />
            <Skeleton className="h-40 rounded-[1.5rem]" />
          </div>
        ) : formats.isError && loaded.length === 0 ? (
          <div role="alert" className="rounded-2xl bg-foreground/[0.04] p-5 text-sm">
            No se pudieron cargar los formatos.{" "}
            <Button variant="link" onClick={() => formats.refetch()}>
              Reintentar
            </Button>
          </div>
        ) : !current ? (
          <EmptyState
            icon={<FileText />}
            title={loaded.length ? (formats.hasNextPage ? "No hay coincidencias entre los formatos cargados" : "Ningún formato coincide") : "Aún no hay formatos publicados"}
            description={
              loaded.length
                ? "Prueba con otra palabra o quita la categoría elegida."
                : isAdmin
                  ? "Sube un PDF y marca dónde van los datos, o crea un formato digital sin PDF. Define la ruta de firmas y los adjuntos. Por ejemplo, un formato de vacaciones."
                  : "Cuando el administrador publique un formato, lo verás aquí para llenarlo."
            }
            action={
              isAdmin && !loaded.length ? (
                <Button asChild>
                  <Link href={"/formatos/nuevo" as never}>
                    <FilePlus2 /> Nuevo formato
                  </Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-6">
            <FormatStage formats={ordered} index={index} onIndex={setPicked} />
            <AnimatePresence mode="wait" initial={false}>
              <FormatDetail key={current.id} format={current} isAdmin={isAdmin} />
            </AnimatePresence>
          </div>
        )}

        {!formats.isLoading && loaded.length > 0 ? (
          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
              {plural(shown.length, "formato visible", "formatos visibles")} entre {loaded.length} cargados.
              {formats.hasNextPage ? " Hay más formatos por cargar; los filtros se aplican a los cargados." : " Has llegado al final del catálogo."}
            </p>
            {formats.hasNextPage ? (
              <Button variant="outline" className="rounded-full" disabled={formats.isFetchingNextPage} onClick={() => formats.fetchNextPage()} aria-label="Cargar más formatos">
                {formats.isFetchingNextPage ? "Cargando más…" : "Cargar más formatos"}
              </Button>
            ) : null}
            {formats.isFetchNextPageError ? <p role="alert" className="w-full text-sm">No se pudo cargar la siguiente página. Conservamos los formatos cargados; vuelve a pulsar Cargar más formatos para reintentar.</p> : null}
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}

export default function FormatosPage() { return <Suspense fallback={<div className="p-8">Cargando formatos…</div>}><FormatosContent /></Suspense>; }

/** Lo que hay que saber del formato elegido antes de llenarlo, y su acción principal. */
function FormatDetail({ format: f, isAdmin }: { format: FormatSummary; isAdmin: boolean }) {
  const reduce = useReducedMotion();
  const stats: [number, string, string][] = [
    [f.fieldCount, "dato", "datos"],
    [f.stepCount, "paso de firma", "pasos de firma"],
    [f.attachmentCount ?? 0, "anexo", "anexos"],
  ];
  return (
    <motion.section
      aria-label={`Formato ${f.name}`}
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduce ? undefined : { opacity: 0, y: -8 }}
      transition={{ duration: 0.35, ease: EASE_OUT }}
      className="grid gap-6 rounded-[1.5rem] bg-background p-6 shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_18px_40px_-28px_rgb(25_25_25/0.25)] sm:p-8 lg:grid-cols-[1fr_auto] lg:items-end"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Tag>{f.category ?? "General"}</Tag>
          <Tag>{kindLabel(f.kind)}</Tag>
          {!f.published ? <Tag tone="dark">Borrador</Tag> : null}
        </div>
        <h2 className="mt-3 text-2xl font-medium tracking-[-0.02em] sm:text-[1.75rem]">{f.name}</h2>
        {f.description ? <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-muted-foreground">{f.description}</p> : null}
        <dl className="mt-6 flex flex-wrap gap-x-10 gap-y-4">
          {stats.map(([n, one, many]) => (
            <div key={many}>
              <dt className="text-[13px] text-muted-foreground">{n === 1 ? one : many}</dt>
              <dd className="mt-0.5 text-2xl font-medium tabular-nums">{n}</dd>
            </div>
          ))}
        </dl>
        {!f.published ? <p className="mt-4 text-sm text-muted-foreground">Aún no lo ve nadie más. Termínalo y publícalo desde Editar.</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 lg:justify-end">
        {isAdmin ? (
          <>
            <Link
              href={`/formatos/${f.id}/editar` as never}
              aria-label={`Editar ${f.name}`}
              className="inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-sm font-medium text-foreground/80 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Pencil className="size-4" aria-hidden /> Editar
            </Link>
            <DeleteFormatButton id={f.id} name={f.name} className="h-11 rounded-full px-4" />
          </>
        ) : null}
        <PillCta href={`/formatos/${f.id}`} label={`${f.published ? "Llenar este formato" : "Abrir borrador"}: ${f.name}`}>
          {f.published ? "Llenar este formato" : "Abrir borrador"}
        </PillCta>
      </div>
    </motion.section>
  );
}
