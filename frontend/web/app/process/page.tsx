"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Download,
  FileText,
  History,
  ListChecks,
  MoreHorizontal,
  PencilLine,
  Plus,
  Search,
  Trash2,
  Upload,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AppShell } from "@/components/layout/app-shell";
import { TallerSubnav } from "@/components/layout/taller-subnav";
import {
  ProcessMap,
  ProcessMapThumb,
  whoShort,
} from "@/components/process-studio/process-map";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/pill-cta";
import { EASE_OUT } from "@/libs/motion";
import { PageHeader } from "@/components/layout/page-header";
import { BpmnStudio } from "@/components/process-studio/bpmn-studio";
import { DmnStudio } from "@/components/bpm/dmn-studio";
import { WizardSteps } from "@/components/ui/wizard-steps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CTA,
  CTA_DOT,
  cardClass,
  control,
  ControlInput,
  FichaRow,
} from "@/components/new/ficha";
import { Field } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { VerticalBuilder } from "@/components/process-studio/vertical-builder";
import {
  currentProcesses,
  type ProcessDefinition,
} from "@/components/process-studio/model";
import {
  ProcessLab,
  ImpactPanel,
} from "@/components/process-studio/process-tools";
import { apiClient } from "@/services/api-client";
import {
  createFlowDefinition,
  convertBpmnToFlow,
  saveFlowDefinition,
  setFlowPublished,
} from "@/services/formats-service";
import {
  allVariables,
  describeWhen,
  emptyFlow,
  flowProblems,
  type Flow,
  type FlowStep,
} from "@/libs/flow";
import { cn } from "@/libs/utils";
import { useSession } from "@/store/session-store";

import { VersionHistory } from "@/components/process-studio/version-history";
import { RunMonitor } from "@/components/process-studio/run-monitor";

type Tab = "constructor" | "diagrama" | "seguimiento" | "decisiones" | "probar";
interface Preflight {
  ready: boolean;
  errors: string[];
  warnings: string[];
  checks: { key: string; label: string; status: string; detail: string }[];
}
const failure = (e: unknown) =>
  toast.error(
    e instanceof Error ? e.message : "No se pudo completar la operación.",
  );
const PILL =
  "group/cta inline-flex h-11 w-fit items-center gap-2.5 rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]";
const FILTERS = [
  ["todos", "Todos"],
  ["publicados", "Listos para usar"],
  ["borradores", "Borradores"],
] as const;
const path = (key: string) => `/process-definitions/${encodeURIComponent(key)}`;

/** Estado de un proceso y su siguiente acción, en texto: nunca depende solo del color. */
function processStatus(d: ProcessDefinition) {
  if (!d.flow)
    return {
      badge: "Sin pasos todavía",
      variant: "warning" as const,
      Icon: CircleAlert,
      next: "Crear los pasos",
      hint: "Solo tiene un diagrama. Falta definir los pasos.",
    };
  if (d.publishedVersion == null)
    return {
      badge: "Borrador",
      variant: "neutral" as const,
      Icon: PencilLine,
      next: d.flow.steps.length ? "Dejar listo" : "Agregar pasos",
      hint: d.flow.steps.length
        ? "Aún no se usa. Revísalo y déjalo listo."
        : "Aún no tiene pasos.",
    };
  if (d.version > d.publishedVersion)
    return {
      badge: "Tiene cambios sin publicar",
      variant: "warning" as const,
      Icon: AlertTriangle,
      next: "Dejar listo",
      hint: "Se usa la versión anterior hasta que lo dejes listo de nuevo.",
    };
  return {
    badge: "Listo para usar",
    variant: "success" as const,
    Icon: CheckCircle2,
    next: "Usarlo en un formato",
    hint: "Ya puedes usarlo en un formato.",
  };
}

/** Botón «atrás» con el mismo aspecto del de PageHeader, pero con acción (confirma cambios sin guardar). */
function BackButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-4 inline-flex min-h-11 w-fit items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowLeft className="size-4" aria-hidden />
      {children}
    </button>
  );
}

export default function ProcessPage() {
  const cache = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const { roles } = useSession();
  const admin = roles.includes("admin");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<string>("todos");
  const reduce = useReducedMotion();
  const defs = useQuery({
    queryKey: ["process-catalog"],
    queryFn: () => apiClient.get<ProcessDefinition[]>("/process-catalog"),
    enabled: admin,
  });
  const rows = useMemo(() => currentProcesses(defs.data ?? []), [defs.data]);
  const selected = rows.find((d) => d.key === selectedKey);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("process")) setSelectedKey(p.get("process"));
    if (p.get("new") === "1") setCreating(true);
  }, []);
  const refresh = () => {
    cache.invalidateQueries({ queryKey: ["process-catalog"] });
    cache.invalidateQueries({ queryKey: ["process-definitions"] });
    cache.invalidateQueries({ queryKey: ["flows"] });
  };
  const importPackage = useMutation({
    mutationFn: async (selectedFile: File) => {
      if (selectedFile.size > 2_000_000)
        throw new Error("El paquete debe pesar menos de 2 MB.");
      return apiClient.post<ProcessDefinition>(
        "/process-packages/import",
        JSON.parse(await selectedFile.text()),
      );
    },
    onSuccess: (d) => {
      refresh();
      setSelectedKey(d.key);
      toast.success("Paquete verificado e importado como borrador.");
    },
    onError: failure,
  });
  const visible = rows.filter(
    (d) =>
      `${d.name} ${d.description ?? ""}`
        .toLocaleLowerCase("es")
        .includes(search.toLocaleLowerCase("es")) &&
      (filter === "todos" ||
        (filter === "publicados"
          ? d.publishedVersion != null
          : d.publishedVersion == null)),
  );
  // Destaca el primer proceso listo para usar: es el que más probablemente se abre.
  const featuredIndex = Math.max(
    0,
    visible.findIndex(
      (d) => d.publishedVersion != null && d.version <= d.publishedVersion,
    ),
  );
  return (
    <AppShell title="Procesos de gastos">
      <main className="mx-auto w-full min-w-0 max-w-[1280px] pt-2 selection:bg-primary/25">
        {!admin ? (
          <>
            <PageHeader
              title="Solicitudes y aprobaciones"
              description="El administrador prepara los procesos. Para enviar una solicitud, elige un formato disponible: su ruta de aprobación ya está lista."
              actions={
                <Button asChild>
                  <Link href="/formatos">
                    Elegir formato
                    <ArrowRight />
                  </Link>
                </Button>
              }
            />
          </>
        ) : creating ? (
          <NewProcess
            onCancel={() => setCreating(false)}
            onCreated={(key) => {
              refresh();
              setCreating(false);
              setSelectedKey(key);
            }}
          />
        ) : selected ? (
          <ProcessDetail
            key={selected.key}
            definition={selected}
            admin={admin}
            onBack={() => setSelectedKey(null)}
            onRefresh={refresh}
            onArchived={() => {
              setSelectedKey(null);
              refresh();
            }}
          />
        ) : (
          <>
            <TallerSubnav />
            <motion.header
              initial={reduce ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, ease: EASE_OUT }}
              className="mb-8 mt-6 flex flex-wrap items-end justify-between gap-4"
            >
              <div className="max-w-2xl">
                <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">
                  Procesos
                </h1>
                <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">
                  Cada proceso es la ruta que sigue una solicitud hasta quedar
                  aprobada. Ábrelo para ver su mapa y cambiar sus pasos.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="hidden"
                  type="file"
                  accept="application/json,.json"
                  ref={file}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) importPackage.mutate(f);
                    e.target.value = "";
                  }}
                />
                <Button
                  variant="outline"
                  className="rounded-full"
                  disabled={importPackage.isPending}
                  onClick={() => file.current?.click()}
                >
                  <Upload /> Importar
                </Button>
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className={PILL}
                >
                  Crear proceso
                  <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/cta:scale-105">
                    <Plus className="size-3.5" strokeWidth={2.25} aria-hidden />
                  </span>
                </button>
              </div>
            </motion.header>
            <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="relative sm:w-72">
                <Search
                  className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  aria-label="Buscar procesos"
                  className="h-11 rounded-full pl-10"
                  placeholder="Buscar un proceso"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div
                role="group"
                aria-label="Filtrar procesos"
                className="flex max-w-full gap-1 self-start overflow-x-auto rounded-full bg-foreground/[0.05] p-1 [scrollbar-width:none]"
              >
                {FILTERS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={filter === id}
                    onClick={() => setFilter(id)}
                    className="relative h-9 shrink-0 whitespace-nowrap rounded-full px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {filter === id ? (
                      <motion.span
                        layoutId="process-filter"
                        transition={{ duration: 0.4, ease: EASE_OUT }}
                        className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_0_0_1px_rgb(25_25_25/0.05)]"
                      />
                    ) : null}
                    <span
                      className={cn(
                        "relative",
                        filter === id
                          ? "font-medium"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            {defs.isPending ? (
              <div
                className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
                role="status"
                aria-label="Cargando procesos"
              >
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-64 rounded-[1.75rem]" />
                ))}
              </div>
            ) : defs.isError ? (
              <div
                role="alert"
                className="rounded-2xl bg-foreground/[0.04] p-5 text-sm"
              >
                <p>No pudimos cargar los procesos.</p>
                <Button
                  variant="outline"
                  className="mt-3 rounded-full"
                  onClick={() => defs.refetch()}
                >
                  Reintentar
                </Button>
              </div>
            ) : visible.length ? (
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <AnimatePresence initial={!reduce} mode="popLayout">
                  {visible.map((d, i) => {
                    const status = processStatus(d);
                    const featured = i === featuredIndex;
                    const ready =
                      d.publishedVersion != null &&
                      d.version <= d.publishedVersion;
                    const steps = d.flow?.steps.length ?? 0;
                    return (
                      <motion.li
                        key={d.key}
                        layout={!reduce}
                        initial={reduce ? false : { opacity: 0, y: 16 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.97 }}
                        transition={{
                          duration: 0.55,
                          delay: Math.min(i, 8) * 0.05,
                          ease: EASE_OUT,
                        }}
                        className={cn(
                          "group relative flex flex-col rounded-[1.75rem] p-3 transition-[box-shadow,transform] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-1",
                          featured
                            ? "bg-foreground text-background shadow-[0_30px_60px_-34px_rgb(25_25_25/0.7)]"
                            : "bg-background shadow-[0_1px_2px_rgb(25_25_25/0.06),0_0_0_1px_rgb(25_25_25/0.04)] hover:shadow-[0_24px_48px_-30px_rgb(25_25_25/0.45),0_0_0_1px_rgb(25_25_25/0.04)]",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedKey(d.key)}
                          className="flex flex-1 flex-col rounded-[1.4rem] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span
                            className={cn(
                              "block rounded-[1.25rem] px-4 py-2",
                              featured
                                ? "bg-background/[0.06] text-background"
                                : "bg-foreground/[0.035] text-foreground",
                            )}
                          >
                            <ProcessMapThumb flow={d.flow} dark={featured} />
                          </span>
                          <span className="mt-4 flex items-start justify-between gap-3 px-2">
                            <span className="min-w-0 break-words text-[17px] font-semibold leading-snug tracking-[-0.01em]">
                              {d.name}
                            </span>
                            <Tag
                              tone={
                                status.variant === "success"
                                  ? "good"
                                  : "neutral"
                              }
                              className={
                                featured && status.variant !== "success"
                                  ? "bg-background/10 text-background/80"
                                  : undefined
                              }
                            >
                              {status.badge}
                            </Tag>
                          </span>
                          <span
                            className={cn(
                              "mt-1.5 px-2 text-sm",
                              featured
                                ? "text-background/60"
                                : "text-muted-foreground",
                            )}
                          >
                            {steps} {steps === 1 ? "paso" : "pasos"}
                            {d.flow?.order === "PARALELO" && steps > 1
                              ? " a la vez"
                              : ""}
                            . {status.hint}
                          </span>
                        </button>
                        <div className="mt-4 flex items-center justify-between gap-2 px-2 pb-1">
                          {ready ? (
                            <Link
                              href={
                                `/formatos?flow=${encodeURIComponent(d.key)}` as never
                              }
                              className={cn(
                                "inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                                featured
                                  ? "bg-background/10 hover:bg-background/15"
                                  : "bg-foreground/[0.05] hover:bg-foreground/[0.08]",
                              )}
                            >
                              {status.next}
                              <ArrowRight className="size-3.5" aria-hidden />
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSelectedKey(d.key)}
                              className={cn(
                                "inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                                featured
                                  ? "bg-background/10 hover:bg-background/15"
                                  : "bg-foreground/[0.05] hover:bg-foreground/[0.08]",
                              )}
                            >
                              {status.next}
                              <ChevronRight className="size-3.5" aria-hidden />
                            </button>
                          )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                aria-label={`Más acciones para ${d.name}`}
                                className={cn(
                                  "grid size-10 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                                  featured
                                    ? "hover:bg-background/10"
                                    : "hover:bg-foreground/[0.06]",
                                )}
                              >
                                <MoreHorizontal className="size-4" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onSelect={() => setSelectedKey(d.key)}
                              >
                                <PencilLine /> Abrir y editar pasos
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </motion.li>
                    );
                  })}
                  {!search && filter === "todos" ? (
                    <motion.li
                      key="__nuevo"
                      layout={!reduce}
                      initial={reduce ? false : { opacity: 0, y: 16 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.55,
                        delay: Math.min(visible.length, 8) * 0.05,
                        ease: EASE_OUT,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setCreating(true)}
                        className="group/new grid size-full min-h-64 place-items-center rounded-[1.75rem] text-sm text-muted-foreground shadow-[inset_0_0_0_1.5px_rgb(25_25_25/0.14)] outline-none transition-colors hover:bg-foreground/[0.03] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="grid justify-items-center gap-3">
                          <span className="grid size-12 place-items-center rounded-full bg-foreground text-primary transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/new:rotate-90 group-hover/new:scale-105">
                            <Plus className="size-5" aria-hidden />
                          </span>
                          Proceso en blanco
                        </span>
                      </button>
                    </motion.li>
                  ) : null}
                </AnimatePresence>
              </ul>
            ) : (
              <EmptyState
                icon={<Workflow />}
                title={
                  rows.length
                    ? "No hay coincidencias"
                    : "El siguiente proceso empieza aquí"
                }
                description={
                  rows.length
                    ? "Prueba otro nombre o cambia el filtro."
                    : "Crea los pasos de aprobación de una solicitud de gastos o de una adquisición."
                }
                action={
                  rows.length ? (
                    <Button
                      variant="outline"
                      className="rounded-full"
                      onClick={() => {
                        setSearch("");
                        setFilter("todos");
                      }}
                    >
                      Quitar filtros
                    </Button>
                  ) : (
                    <Button
                      className="rounded-full"
                      onClick={() => setCreating(true)}
                    >
                      <Plus /> Crear proceso
                    </Button>
                  )
                }
              />
            )}
          </>
        )}
      </main>
    </AppShell>
  );
}

function NewProcess({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (key: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () =>
      createFlowDefinition({
        name: name.trim(),
        description: description.trim(),
        flow: emptyFlow(),
      }),
    onSuccess: (d) => {
      toast.success("Proceso creado. Ahora define sus pasos.");
      onCreated(d.key);
    },
    onError: failure,
  });
  const ready = name.trim().length >= 3;
  return (
    <section>
      <BackButton onClick={onCancel}>Volver a procesos</BackButton>
      <h1 className={TITLE}>Crear proceso</h1>
      <p className="mt-3 max-w-[62ch] text-pretty text-base leading-relaxed text-muted-foreground">
        Empieza con un nombre claro. Después agregarás los pasos de aprobación.
      </p>
      <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <form
          className={cardClass}
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) create.mutate();
          }}
        >
          <FichaRow label="Nombre" htmlFor="proceso-nombre">
            <ControlInput
              id="proceso-nombre"
              autoFocus
              required
              minLength={3}
              maxLength={120}
              placeholder="Ej. Solicitud de gastos de viaje"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </FichaRow>
          <FichaRow
            label="¿Para qué se usa?"
            hint="Opcional"
            htmlFor="proceso-uso"
          >
            <textarea
              id="proceso-uso"
              rows={4}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={cn(
                control,
                "h-auto min-h-[128px] resize-y px-4 py-3.5 leading-snug",
              )}
            />
          </FichaRow>
          <div className="mt-4 flex flex-col-reverse gap-3 border-t border-[#e3e6e0] pt-7 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="ghost"
              className="h-[52px] px-6 text-[15px]"
              onClick={onCancel}
            >
              Cancelar
            </Button>
            <button
              type="submit"
              disabled={create.isPending || !ready}
              className={cn(CTA, "max-sm:w-full max-sm:justify-between")}
            >
              {create.isPending ? "Creando…" : "Crear y definir los pasos"}
              <span className={CTA_DOT}>
                <ArrowRight className="size-4" strokeWidth={2.25} aria-hidden />
              </span>
            </button>
          </div>
        </form>
        <aside
          aria-labelledby="proceso-sigue"
          className="self-start rounded-[28px] bg-foreground p-7 text-background sm:p-8"
        >
          <h2
            id="proceso-sigue"
            className="text-xl font-medium tracking-[-0.015em]"
          >
            Qué sigue
          </h2>
          <ol className="mt-6 space-y-5">
            {NEXT_STEPS.map(([title, text], n) => (
              <li key={title} className="flex gap-4">
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-foreground"
                >
                  {n + 1}
                </span>
                <span>
                  <span className="block text-[15px] font-semibold">
                    {title}
                  </span>
                  <span className="mt-1 block text-sm leading-relaxed text-background/70">
                    {text}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </section>
  );
}

/** Título de página de la línea Despacho, igual que en Procesos, Flujos y Tablas. */
const TITLE =
  "text-balance break-words text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]";

const NEXT_STEPS = [
  ["Define los pasos", "Quién revisa, quién firma y en qué casos."],
  ["Revisa y deja listo", "Comprobamos que no falte nada."],
  ["Úsalo en un formato", "Cada solicitud sigue este camino."],
] as const;

type StepState = "done" | "current" | "pending";

/** Avance real del proceso con el mismo indicador de los asistentes: palomita verde lo completo, carbón con barra verde el paso actual, gris lo pendiente. */
function ProcessProgress({
  steps,
}: {
  steps: {
    id: string;
    label: string;
    state: StepState;
    href?: string;
    onNavigate?: (e: React.MouseEvent) => void;
  }[];
}) {
  const icons = [ListChecks, ClipboardCheck, FileText];
  const current = Math.max(
    0,
    steps.findIndex((s) => s.state === "current"),
  );
  return (
    <WizardSteps
      className="py-3"
      ariaLabel="Preparar el proceso"
      current={current}
      steps={steps.map((s, i) => ({
        id: s.id,
        label: s.label,
        icon: icons[i] ?? ListChecks,
        done: s.state === "done",
        href: s.href,
        onNavigate: s.onNavigate,
      }))}
    />
  );
}

/** Panel oscuro del paso elegido en el mapa: lo esencial a la mano y el resto en la lista de pasos. */
function StepInspector({
  flow,
  stepId,
  readOnly,
  onChange,
}: {
  flow: Flow;
  stepId: string | null;
  readOnly: boolean;
  onChange: (flow: Flow) => void;
}) {
  const reduce = useReducedMotion();
  const index = flow.steps.findIndex((s) => s.id === stepId);
  const step = index >= 0 ? flow.steps[index] : undefined;
  const update = (changes: Partial<FlowStep>) =>
    onChange({
      ...flow,
      steps: flow.steps.map((s) =>
        s.id === stepId ? { ...s, ...changes } : s,
      ),
    });
  return (
    <aside
      aria-label="Paso elegido"
      className="relative flex flex-col overflow-hidden rounded-[1.75rem] bg-foreground p-6 text-background"
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={step?.id ?? "nada"}
          initial={reduce ? false : { opacity: 0, x: 16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={reduce ? undefined : { opacity: 0, x: -12 }}
          transition={{ duration: 0.35, ease: EASE_OUT }}
        >
          {step ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-background/55">
                  Pieza elegida · paso {index + 1} de {flow.steps.length}
                </p>
              </div>
              <label className="mt-2 block lg:max-w-xl">
                <span className="sr-only">Nombre del paso</span>
                <input
                  value={step.label}
                  readOnly={readOnly}
                  onChange={(e) => update({ label: e.target.value })}
                  className="w-full rounded-xl bg-transparent px-0 py-1 text-[22px] font-semibold tracking-[-0.015em] outline-none transition-colors focus-visible:bg-background/[0.06] focus-visible:px-2"
                />
              </label>
              <dl className="mt-5 grid gap-4 text-sm lg:grid-cols-3 xl:grid-cols-1">
                <div>
                  <dt className="text-xs text-background/55">Quién responde</dt>
                  <dd className="mt-1.5 rounded-xl bg-background/[0.07] px-3.5 py-2.5">
                    {whoShort(step)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-background/55">Qué hace</dt>
                  <dd className="mt-1.5 flex gap-1 rounded-full bg-background/[0.07] p-1">
                    {(
                      [
                        ["REVISOR", "Revisa y aprueba"],
                        ["FIRMANTE", "Firma"],
                      ] as const
                    ).map(([role, label]) => (
                      <button
                        key={role}
                        type="button"
                        disabled={readOnly}
                        aria-pressed={step.role === role}
                        onClick={() => update({ role })}
                        className="relative h-9 flex-1 rounded-full text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default"
                      >
                        {step.role === role ? (
                          <motion.span
                            layoutId="inspector-role"
                            transition={{ duration: 0.35, ease: EASE_OUT }}
                            className="absolute inset-0 rounded-full bg-primary"
                          />
                        ) : null}
                        <span
                          className={cn(
                            "relative",
                            step.role === role
                              ? "font-medium text-[#191919]"
                              : "text-background/70",
                          )}
                        >
                          {label}
                        </span>
                      </button>
                    ))}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-background/55">Cuándo aplica</dt>
                  <dd className="mt-1.5 rounded-xl bg-background/[0.07] px-3.5 py-2.5">
                    {step.when?.length
                      ? `Solo si ${describeWhen(step.when, allVariables(flow))}`
                      : "Siempre"}
                  </dd>
                </div>
              </dl>
              <button
                type="button"
                onClick={() =>
                  document.getElementById(`paso-${step.id}`)?.scrollIntoView({
                    behavior: reduce ? "auto" : "smooth",
                    block: "center",
                  })
                }
                className="mt-5 inline-flex h-10 items-center gap-1.5 rounded-full bg-background/10 px-4 text-sm font-medium outline-none transition-colors hover:bg-background/15 focus-visible:ring-2 focus-visible:ring-primary"
              >
                {readOnly ? "Ver el paso completo" : "Editar quién y cuándo"}
                <ChevronRight className="size-3.5" aria-hidden />
              </button>
            </>
          ) : (
            <div className="grid min-h-24 place-items-center text-center text-sm text-background/65">
              <p>
                {flow.steps.length
                  ? "Elige un paso en el mapa para verlo aquí."
                  : "Este proceso todavía no tiene pasos. Agrégalos abajo."}
              </p>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
      <p className="mt-6 flex items-center gap-2 border-t border-background/10 pt-4 text-xs text-background/55 xl:mt-auto">
        <Check className="size-3.5 text-primary" aria-hidden />
        {flow.order === "PARALELO"
          ? "Todos reciben la solicitud a la vez."
          : "Se avisa a cada uno en orden."}{" "}
        Plazo de {flow.slaHours} horas.
      </p>
    </aside>
  );
}

function ProcessDetail({
  definition: d,
  admin,
  onBack,
  onRefresh,
  onArchived,
}: {
  definition: ProcessDefinition;
  admin: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onArchived: () => void;
}) {
  const [tab, setTab] = useState<Tab>("constructor");
  const [history, setHistory] = useState(false);
  const [archive, setArchive] = useState(false);
  const [draft, setDraft] = useState<Flow | null>(d.flow ?? null);
  const [name, setName] = useState(d.name);
  const [saveXml, setSaveXml] = useState<(() => Promise<string>) | null>(null);
  const [xmlDirty, setXmlDirty] = useState(false);
  const [diagramOpen, setDiagramOpen] = useState(false);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [picked, setPicked] = useState<string | null>(
    d.flow?.steps[0]?.id ?? null,
  );
  const flowDirty =
    JSON.stringify(draft) !== JSON.stringify(d.flow ?? null) || name !== d.name;
  const dirty = flowDirty || xmlDirty;
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("tab");
    if (
      ["constructor", "diagrama", "seguimiento", "probar"].includes(
        requested ?? "",
      )
    )
      setTab(requested as Tab);
  }, []);
  useEffect(() => {
    setDraft(d.flow ?? null);
    setName(d.name);
    setPreflight(null);
  }, [d.id, d.flow, d.name]);
  useEffect(() => {
    if (!dirty) return;
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  const saved = (message: string) => {
    toast.success(message);
    setPreflight(null);
    onRefresh();
  };
  const save = useMutation({
    mutationFn: () =>
      saveFlowDefinition(d.key, { name: name.trim(), flow: draft! }),
    onSuccess: () => {
      setXmlDirty(false);
      saved("Cambios guardados.");
    },
    onError: failure,
  });
  const validate = useMutation({
    mutationFn: () =>
      apiClient.post<Preflight>(
        `${path(d.key)}/preflight`,
        draft ? { flow: draft } : {},
      ),
    onSuccess: setPreflight,
    onError: failure,
  });
  const publish = useMutation({
    mutationFn: async () => {
      const result = await apiClient.post<Preflight>(
        `${path(d.key)}/preflight`,
        {},
      );
      setPreflight(result);
      if (!result.ready)
        throw new Error(
          "Resuelve los puntos indicados antes de dejarlo listo.",
        );
      return setFlowPublished(d.key, d.version, true);
    },
    onSuccess: () => saved("Listo para usar. Ya puedes usarlo en un formato."),
    onError: failure,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.delete(path(d.key)),
    onSuccess: () => {
      toast.success(
        "Proceso retirado. Sus solicitudes y su historial se conservan.",
      );
      onArchived();
    },
    onError: failure,
  });
  const bpmn = useMutation({
    mutationFn: async () => {
      if (!saveXml) throw new Error("El diagrama todavía está cargando.");
      return apiClient.put(path(d.key), { bpmnXml: await saveXml() });
    },
    onSuccess: () => {
      setXmlDirty(false);
      saved("Diagrama guardado.");
    },
    onError: failure,
  });
  const convert = useMutation({
    mutationFn: async () => {
      // Si el diagrama no se ha abierto, se usa el guardado: no hace falta montar el modelador.
      const xml = saveXml ? await saveXml() : d.bpmnXml;
      return convertBpmnToFlow(xml, draft?.variables);
    },
    onSuccess: (r) => {
      if (!r.flow) {
        toast.error(r.errors.join(" "));
        return;
      }
      setDraft(r.flow);
      setTab("constructor");
      toast.success(
        "Pasos creados. Revisa quién responde en cada uno y guarda los cambios.",
      );
      if (r.warnings.length) toast.info(r.warnings.join(" "));
    },
    onError: failure,
  });
  const exportPackage = useMutation({
    mutationFn: () => apiClient.get<unknown>(`${path(d.key)}/export`),
    onSuccess: (data) => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `${d.key}-v${d.version}.prestige.json`;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: failure,
  });
  const back = () => {
    if (
      dirty &&
      !window.confirm("Tienes cambios sin guardar. ¿Salir del proceso?")
    )
      return;
    onBack();
  };
  const confirmLeaveToFormats = (e: React.MouseEvent) => {
    if (dirty && !window.confirm("Tienes cambios sin guardar. ¿Ir a formatos?"))
      e.preventDefault();
  };
  const tabs: [Tab, string][] = [["constructor", "Pasos"]];
  if (admin) tabs.push(["probar", "Probar antes de usar"]);
  tabs.push(["seguimiento", "En curso"]);
  if (d.dmnXml && !d.dmnXml.includes("Determinar SLA y orden"))
    tabs.push(["decisiones", "Tabla de decisiones"]);
  tabs.push(["diagrama", "Diagrama (solo si lo necesitas)"]);

  const hasSteps = (d.flow?.steps.length ?? 0) > 0;
  const isPublished =
    d.publishedVersion != null && d.version <= d.publishedVersion;
  const current = !hasSteps ? 0 : !isPublished ? 1 : 2;
  const stateOf = (i: number): StepState =>
    i < current ? "done" : i === current ? "current" : "pending";
  const formatsHref = `/formatos?flow=${encodeURIComponent(d.key)}`;
  const nextHelp = [
    draft
      ? "Agrega los pasos por los que irá la solicitud y quién responde en cada uno."
      : "Este proceso solo tiene un diagrama. Crea sus pasos para poder editarlo.",
    dirty
      ? "Guarda tus cambios y después déjalo listo para usar."
      : "Revisamos que todo esté completo y queda disponible para tus formatos.",
    dirty
      ? "Guarda tus cambios y vuelve a dejarlo listo. Mientras tanto se sigue usando la versión anterior."
      : "Ya está listo. Elige en qué formato se va a usar.",
  ][current];
  const saveBlocked =
    save.isPending ||
    !flowDirty ||
    !draft ||
    name.trim().length < 3 ||
    (draft ? flowProblems(draft).length > 0 : false);
  const saveFlow = () => {
    if (
      xmlDirty &&
      !window.confirm(
        "Al guardar los pasos se vuelve a dibujar el diagrama y se pierden sus cambios sin guardar. ¿Continuar?",
      )
    )
      return;
    save.mutate();
  };
  /** Un solo botón con relleno: la acción que toca ahora. */
  const primary = !admin ? null : current === 2 && !dirty ? (
    <Button variant="brand" asChild>
      <Link href={formatsHref as never} onClick={confirmLeaveToFormats}>
        Usarlo en un formato <ArrowRight />
      </Link>
    </Button>
  ) : flowDirty ? (
    <Button variant="brand" disabled={saveBlocked} onClick={saveFlow}>
      {save.isPending ? "Guardando…" : "Guardar cambios"}
    </Button>
  ) : xmlDirty ? (
    <Button variant="brand" disabled={!saveXml || bpmn.isPending} onClick={() => bpmn.mutate()}>
      {bpmn.isPending ? "Guardando…" : "Guardar el diagrama"}
    </Button>
  ) : current === 1 ? (
    <Button variant="brand" disabled={publish.isPending} onClick={() => publish.mutate()}>
      {publish.isPending ? "Revisando…" : "Dejar listo para usar"}
    </Button>
  ) : null;

  return (
    <>
      <BackButton onClick={back}>Todos los procesos</BackButton>
      <header className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-5">
        <div className="min-w-0 max-w-[62ch]">
          <h1 className={TITLE}>{d.name}</h1>
          <p className="mt-3 text-pretty text-base leading-relaxed text-muted-foreground">
            {d.description || "Aquí defines el camino que sigue cada solicitud."}
          </p>
          <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
            <Tag tone={dirty ? "dark" : "good"} className="gap-1.5">
              {dirty ? (
                <AlertTriangle className="size-3.5" aria-hidden />
              ) : (
                <Check className="size-3.5" aria-hidden />
              )}
              {dirty ? "Cambios sin guardar" : "Todo guardado"}
            </Tag>
            <span>
              {d.publishedVersion
                ? `Se está usando la versión ${d.publishedVersion}`
                : "Todavía no se usa"}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setHistory(true)}>
            <History /> Historial de cambios
          </Button>
          {admin && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <MoreHorizontal /> Más
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={exportPackage.isPending}
                  onSelect={() => exportPackage.mutate()}
                >
                  <Download /> Descargar una copia del proceso
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  onSelect={() => setArchive(true)}
                >
                  <Trash2 /> Eliminar proceso
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>
      <ProcessProgress
        steps={[
          { id: "disenar", label: "Define los pasos", state: stateOf(0) },
          { id: "publicar", label: "Revisa y deja listo", state: stateOf(1) },
          {
            id: "usar",
            label: "Úsalo en un formato",
            state: stateOf(2),
            href: isPublished ? formatsHref : undefined,
            onNavigate: confirmLeaveToFormats,
          },
        ]}
      />
      <div
        className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-[24px] bg-foreground py-4 pl-6 pr-4 text-background"
        data-tour="process-next"
      >
        <p className="min-w-0 flex-1 basis-64 text-[15px] leading-snug text-background/75">
          <span className="font-semibold text-background">Qué sigue: </span>
          {nextHelp}
        </p>
        {primary}
      </div>
      <div
        role="tablist"
        aria-label="Vistas del proceso"
        className="mt-7 flex w-fit max-w-full gap-1 overflow-x-auto rounded-full bg-foreground/[0.05] p-1 [scrollbar-width:none]"
      >
        {tabs.map(([id, label]) => (
          <button
            key={id}
            id={`tab-${id}`}
            role="tab"
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                return;
              e.preventDefault();
              const index = tabs.findIndex(([key]) => key === id);
              const nextIndex =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? tabs.length - 1
                    : (index +
                        (e.key === "ArrowRight" ? 1 : -1) +
                        tabs.length) %
                      tabs.length;
              const next = tabs[nextIndex]![0];
              setTab(next);
              document.getElementById(`tab-${next}`)?.focus();
            }}
            className={cn(
              "relative h-11 shrink-0 whitespace-nowrap rounded-full px-5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              tab === id
                ? "font-semibold text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab === id ? (
              <motion.span
                aria-hidden
                layoutId="process-tab"
                transition={{ duration: 0.4, ease: EASE_OUT }}
                className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_0_0_1px_rgb(25_25_25/0.05)]"
              />
            ) : null}
            <span className="relative">{label}</span>
          </button>
        ))}
      </div>
      <section
        role="tabpanel"
        id={`panel-${tab}`}
        aria-labelledby={`tab-${tab}`}
        className="py-6"
      >
        {tab === "constructor" && (
          <>
            {draft ? (
              <>
                <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                  <Field
                    label="Nombre del proceso"
                    htmlFor="proceso-nombre-edicion"
                    className="w-full max-w-lg"
                  >
                    <Input
                      id="proceso-nombre-edicion"
                      disabled={!admin}
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        setPreflight(null);
                      }}
                    />
                  </Field>
                  {admin && (
                    <Button
                      variant="outline"
                      disabled={validate.isPending}
                      onClick={() => validate.mutate()}
                    >
                      {validate.isPending
                        ? "Revisando…"
                        : "Revisar que todo esté bien"}
                    </Button>
                  )}
                </div>
                <div className="mb-8 grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
                  <ProcessMap
                    flow={draft}
                    selected={picked}
                    onSelect={(id) => setPicked(id)}
                  />
                  <StepInspector
                    flow={draft}
                    stepId={picked}
                    readOnly={!admin}
                    onChange={(flow) => {
                      setDraft(flow);
                      setPreflight(null);
                    }}
                  />
                </div>
                <VerticalBuilder
                  value={draft}
                  onChange={(flow) => {
                    setDraft(flow);
                    setPreflight(null);
                  }}
                  readOnly={!admin}
                  onTest={admin ? () => setTab("probar") : undefined}
                  selected={picked}
                  onSelect={setPicked}
                />
              </>
            ) : (
              <EmptyState
                icon={<Workflow />}
                title="Este proceso solo tiene un diagrama"
                description="Todavía no tiene pasos que puedas editar. Podemos crearlos a partir del diagrama y después cambias quién responde en cada uno."
                action={
                  admin ? (
                    <Button
                      disabled={convert.isPending}
                      onClick={() => convert.mutate()}
                    >
                      {convert.isPending
                        ? "Creando los pasos…"
                        : "Crear los pasos a partir del diagrama"}
                    </Button>
                  ) : undefined
                }
              />
            )}
            {preflight && (
              <div
                className="mt-8 rounded-[24px] bg-background p-5 shadow-card sm:p-7"
                role="status"
              >
                <h2 className="font-semibold">
                  {preflight.ready
                    ? "Todo en orden: ya puedes dejarlo listo para usar"
                    : "Revisa estos puntos antes de dejarlo listo"}
                </h2>
                <ul className="mt-4 divide-y divide-border">
                  {preflight.checks.map((check) => (
                    <li className="py-3 text-sm" key={check.key}>
                      <p className="flex items-center gap-2 font-medium">
                        {check.status === "pass" ? (
                          <CheckCircle2 className="size-4 shrink-0" />
                        ) : check.status === "warn" ? (
                          <AlertTriangle className="size-4 shrink-0" />
                        ) : (
                          <CircleAlert className="size-4 shrink-0" />
                        )}
                        {check.label}
                        <span className="ml-auto shrink-0 text-sm font-normal text-muted-foreground">
                          {check.status === "pass"
                            ? "Correcto"
                            : check.status === "warn"
                              ? "Aviso"
                              : "Por resolver"}
                        </span>
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        {check.detail}
                      </p>
                    </li>
                  ))}
                </ul>
                {[...preflight.errors, ...preflight.warnings].map((message) => (
                  <p key={message} className="mt-2 text-sm">
                    {message}
                  </p>
                ))}
              </div>
            )}
            {admin && <ImpactPanel processKey={d.key} />}
          </>
        )}
        {tab === "probar" &&
          admin &&
          (draft ? (
            <ProcessLab processKey={d.key} flow={draft} />
          ) : (
            <EmptyState
              icon={<Workflow />}
              title="Primero crea los pasos"
              description="Para probar cómo se aprobaría una solicitud, el proceso necesita sus pasos."
              action={
                <Button
                  variant="outline"
                  disabled={convert.isPending}
                  onClick={() => convert.mutate()}
                >
                  {convert.isPending
                    ? "Creando los pasos…"
                    : "Crear los pasos a partir del diagrama"}
                </Button>
              }
            />
          ))}
        {tab === "diagrama" && (
          <p className="mb-4 max-w-2xl text-sm text-muted-foreground">
            No hace falta para armar un proceso: los pasos de la primera pestaña
            son suficientes. El diagrama es una vista técnica para quien ya sabe
            modelar procesos.
          </p>
        )}
        {(tab === "diagrama" || diagramOpen) && (
          <div hidden={tab !== "diagrama"}>
            <details
              className="rounded-[20px] bg-background shadow-card"
              open={diagramOpen}
              onToggle={(e) => setDiagramOpen(e.currentTarget.open)}
            >
              <summary className="flex min-h-11 cursor-pointer items-center px-4 py-3 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {diagramOpen ? "Ocultar el diagrama" : "Mostrar el diagrama"}
              </summary>
              <div className="border-t border-border p-4">
                <p
                  role="note"
                  className="mb-4 flex items-start gap-2 rounded-md bg-muted/60 px-3 py-2 text-sm"
                >
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden
                  />
                  Cuidado: mover o borrar elementos aquí no cambia quién
                  aprueba. Para eso usa la pestaña «Pasos».
                </p>
                {xmlDirty && (
                  <p role="status" className="mb-3 text-sm font-medium">
                    Diagrama con cambios sin guardar. Se conservan al cambiar de
                    pestaña.
                  </p>
                )}
                {admin && (
                  <div className="mb-4 flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={!saveXml || bpmn.isPending}
                      onClick={() => {
                        if (
                          flowDirty &&
                          !window.confirm(
                            "Guardar el diagrama creará una versión sin pasos editables. Los pasos sin guardar se reemplazarán. ¿Continuar?",
                          )
                        )
                          return;
                        bpmn.mutate();
                      }}
                    >
                      Guardar diagrama
                    </Button>
                    <Button
                      variant="outline"
                      disabled={!saveXml || convert.isPending}
                      onClick={() => convert.mutate()}
                    >
                      {convert.isPending
                        ? "Creando los pasos…"
                        : "Crear los pasos a partir de este diagrama"}
                    </Button>
                  </div>
                )}
                {diagramOpen && (
                  <div className="h-[70vh] min-h-[480px] overflow-hidden rounded-lg border border-border">
                    <BpmnStudio
                      key={`${d.id}-${d.version}`}
                      xml={d.bpmnXml}
                      visible={tab === "diagrama"}
                      onReady={(fn) => setSaveXml(fn ? () => fn : null)}
                      onDirtyChange={setXmlDirty}
                    />
                  </div>
                )}
              </div>
            </details>
          </div>
        )}
        {tab === "seguimiento" && <RunMonitor definition={d} />}
        {tab === "decisiones" && d.dmnXml && (
          <>
            <p className="mb-5 max-w-2xl text-sm text-muted-foreground">
              Tabla de decisiones asociada a este proceso. Las reglas que sí se
              aplican se configuran en Pasos → Datos y reglas (avanzado).
            </p>
            <DmnStudio xml={d.dmnXml} />
          </>
        )}
      </section>
      <VersionHistory
        open={history}
        onOpenChange={setHistory}
        definition={d}
        admin={admin}
        onRestored={onRefresh}
      />
      <ConfirmDialog
        open={archive}
        onOpenChange={setArchive}
        title="¿Eliminar este proceso?"
        description="Se retirará de la lista. Las solicitudes y el historial se conservan. Los formatos que ya lo usan siguen funcionando: revisa dónde se usa si también quieres retirarlos."
        confirmLabel="Eliminar proceso"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}
