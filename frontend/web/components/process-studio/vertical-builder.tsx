"use client";

import * as React from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  CircleCheck,
  GitFork,
  GripVertical,
  Merge,
  PenLine,
  Plus,
  Signature,
  Trash2,
  X,
} from "lucide-react";
import { FlowEditor } from "@/components/formats/flow-editor";
import { PersonPicker } from "@/components/formats/person-picker";
import { SentenceChip } from "@/components/flow/sentence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  allVariables,
  flowProblems,
  newId,
  OP_LABEL,
  opsFor,
  type Condition,
  type Flow,
  type FlowStep,
  type FlowVariable,
  type Op,
} from "@/libs/flow";
import {
  appliesTo,
  listJoin,
  otherConditions,
  pathBreaks,
  pathDimension,
  shortOption,
  withAppliesTo,
  withWhen,
  type PathDimension,
} from "@/libs/flow-paths";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/**
 * Editor de pasos como «tabla de caminos»: una fila de una línea por paso y una columna por cada caso (p. ej. cada tipo
 * de gasto) con un punto donde el paso aplica, así cada columna se lee como el camino de ese caso. El paso elegido se
 * edita en el panel oscuro; «aplica para» se marca con casillas en vez de repetir «es distinto de» en cada paso.
 */

const actionVerb = (role: FlowStep["role"]) =>
  role === "REVISOR" ? "revisa y aprueba" : "firma";

function whoText(step: FlowStep): string | null {
  const who = step.who;
  if (who.type === "initiator") return "Quien solicita";
  if (who.type === "fixed") return who.signerId ? who.name || who.email || "Persona elegida" : null;
  if (who.type === "lookup") return "Según una tabla de consulta";
  return "Se elige al enviar";
}

function conditionText(c: Condition, variables: readonly FlowVariable[]) {
  const label = variables.find((v) => v.key === c.variable)?.label ?? c.variable;
  return `${label} ${OP_LABEL[c.op]} ${String(c.value) === "" ? "…" : c.value}`;
}

const COL = 68;
const gridOf = (n: number) =>
  `40px minmax(0,1fr) 132px${n ? ` repeat(${n}, ${COL}px)` : ""}`;

export function VerticalBuilder({
  value,
  onChange,
  readOnly = false,
  onTest,
  selected,
  onSelect,
}: {
  value: Flow;
  onChange: (flow: Flow) => void;
  readOnly?: boolean;
  /** Si se da, el panel del paso muestra «Probar antes de usar». */
  onTest?: () => void;
  /** Paso elegido desde fuera (p. ej. en el mapa); sin esto la tabla lleva su propia selección. */
  selected?: string | null;
  onSelect?: (id: string) => void;
}) {
  const reduce = useReducedMotion();
  const [ownPick, setOwnPick] = React.useState<string | null>(value.steps[0]?.id ?? null);
  const picked = selected !== undefined && value.steps.some((s) => s.id === selected) ? selected : ownPick;
  const pick = (id: string) => {
    setOwnPick(id);
    onSelect?.(id);
  };
  const [focus, setFocus] = React.useState<string | null>(null);
  const panelRef = React.useRef<HTMLElement>(null);
  /** En pantallas angostas el panel queda debajo de la tabla: al tocar un paso se baja hasta él. */
  const pickFromRow = (id: string) => {
    pick(id);
    if (window.matchMedia("(max-width: 1023px)").matches)
      requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }));
  };

  const dim = pathDimension(value);
  const n = dim?.options.length ?? 0;
  const variables = allVariables(value);
  const breaks = pathBreaks(value, dim);
  const problems = flowProblems(value);
  const index = value.steps.findIndex((s) => s.id === picked);
  const step = index >= 0 ? value.steps[index] : undefined;

  const setSteps = (steps: FlowStep[]) => onChange({ ...value, steps });
  const updateAt = (i: number, next: FlowStep) =>
    setSteps(value.steps.map((s, j) => (i === j ? next : s)));
  const reorder = (from: number, to: number) => {
    const next = [...value.steps];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setSteps(next);
  };
  const addStep = () => {
    const id = newId("etapa");
    setSteps([
      ...value.steps,
      { id, label: "Nuevo paso", role: "REVISOR", who: { type: "ask", prompt: "¿Quién revisa esta solicitud?" } },
    ]);
    pick(id);
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = value.steps.map((s) => s.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from >= 0 && to >= 0) reorder(from, to);
  };

  const counts = dim ? dim.options.map((o) => value.steps.filter((s) => appliesTo(s, dim).includes(o)).length) : [];
  const minWidth = 40 + 280 + 132 + n * COL;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Así funciona este proceso</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {dim
              ? `Cada fila es un paso y cada columna, un caso de «${dim.label}». Toca un paso para cambiarlo.`
              : "Cada fila es un paso, en orden. Toca un paso para cambiarlo."}
          </p>
        </div>
        {dim ? (
          <div className="flex max-w-full items-center gap-3">
            <span className="hidden text-sm text-muted-foreground sm:inline">Resaltar el camino de</span>
            <div
              role="group"
              aria-label={`Resaltar el camino de un caso de ${dim.label}`}
              className="flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-foreground/[0.05] p-1"
            >
              {[null, ...dim.options].map((o, i) => {
                const on = focus === o;
                return (
                  <button
                    key={o ?? "todos"}
                    type="button"
                    aria-pressed={on}
                    title={o ?? undefined}
                    onClick={() => setFocus(o)}
                    className={cn(
                      "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {on ? (
                      <motion.span
                        layoutId="camino-foco"
                        transition={reduce ? { duration: 0 } : { duration: 0.35, ease: EASE_OUT }}
                        className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgba(25,25,25,.08),0_6px_16px_-10px_rgba(25,25,25,.4)]"
                      />
                    ) : null}
                    <span className="relative">{o ? shortOption(o) : "Todos"}</span>
                    <span className={cn("relative text-xs", on ? "font-semibold text-[#5f8a00]" : "")}>
                      {o ? counts[i - 1] : value.steps.length}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_350px]">
        <div className="min-w-0">
          {value.steps.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border px-4 py-8 text-center">
              <p className="font-medium">Todavía no hay pasos</p>
              <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                Un paso es una persona que revisa, aprueba o firma. Empieza agregando el primero.
              </p>
              {!readOnly && (
                <Button className="mt-4" onClick={addStep}>
                  <Plus /> Agregar el primer paso
                </Button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-3xl bg-card px-3 pb-3 pt-2 shadow-card">
              <div className="sm:min-w-[var(--camino-min)]" style={{ "--camino-min": `${minWidth}px` } as React.CSSProperties}>
                <div
                  aria-hidden
                  className="hidden h-14 items-end pb-2 text-xs text-muted-foreground sm:grid"
                  style={{ gridTemplateColumns: gridOf(n) }}
                >
                  <span />
                  <span>Paso · quién</span>
                  <span>Hace</span>
                  {dim?.options.map((o, i) => (
                    <span
                      key={o}
                      title={o}
                      className={cn(
                        "flex flex-col items-center gap-0.5 rounded-t-xl pt-1.5 transition-colors",
                        focus === o && "bg-[#f1f8df]",
                      )}
                    >
                      <span className="max-w-full truncate px-1 font-semibold text-foreground">{shortOption(o)}</span>
                      <span className="font-semibold text-[#5f8a00]">{counts[i]}</span>
                    </span>
                  ))}
                </div>
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
                  onDragEnd={onDragEnd}
                  accessibility={{
                    screenReaderInstructions: {
                      draggable:
                        "Para mover, pulsa Espacio, usa las flechas arriba y abajo, y pulsa Espacio otra vez para soltar o Escape para cancelar.",
                    },
                  }}
                >
                  <SortableContext items={value.steps.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                    <ol aria-label="Pasos del proceso">
                      {value.steps.map((s, i) => (
                        <PathRow
                          key={s.id}
                          step={s}
                          n={i + 1}
                          dim={dim}
                          variables={variables}
                          picked={s.id === picked}
                          dimmed={!!dim && focus !== null && !appliesTo(s, dim).includes(focus)}
                          focus={focus}
                          brk={breaks.get(s.id)}
                          canDrag={!readOnly && value.steps.length > 1}
                          onPick={() => pickFromRow(s.id)}
                          reduce={!!reduce}
                        />
                      ))}
                    </ol>
                  </SortableContext>
                </DndContext>
                <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pl-10 text-sm text-muted-foreground">
                  <CircleCheck aria-hidden className="size-4" />
                  Fin: se guarda el documento con su expediente
                </div>
              </div>
            </div>
          )}
          {!readOnly && value.steps.length > 0 && (
            <Button variant="outline" className="mt-3 min-h-11 w-full border-dashed" onClick={addStep}>
              <Plus /> Agregar otro paso
            </Button>
          )}
          <p className="mt-4 rounded-2xl bg-muted px-4 py-3 text-base leading-[2.25]">
            Cada paso se avisa{" "}
            <SentenceChip
              title="¿En qué orden?"
              readOnly={readOnly}
              label={value.order === "PARALELO" ? "todos a la vez" : "uno tras otro"}
            >
              <Select
                aria-label="Orden de los pasos"
                value={value.order}
                onChange={(e) => onChange({ ...value, order: e.target.value as Flow["order"] })}
              >
                <option value="SECUENCIAL">Un paso a la vez</option>
                <option value="PARALELO">Todos al mismo tiempo</option>
              </Select>
            </SentenceChip>
            . En total, el proceso debe terminar en{" "}
            <SentenceChip title="Tiempo máximo para completar (en horas)" readOnly={readOnly} label={String(value.slaHours)}>
              <Input
                aria-label="Horas para completar"
                type="number"
                min="1"
                value={value.slaHours}
                onChange={(e) => onChange({ ...value, slaHours: Number(e.target.value) })}
              />
            </SentenceChip>{" "}
            horas.
          </p>
        </div>

        <aside
          ref={panelRef}
          aria-label="Paso elegido"
          className="flex h-fit flex-col overflow-hidden rounded-[1.75rem] bg-foreground p-6 text-background shadow-elevated scroll-mt-24 lg:sticky lg:top-24"
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={step?.id ?? "nada"}
              initial={reduce ? false : { opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduce ? undefined : { opacity: 0, x: -12 }}
              transition={{ duration: 0.3, ease: EASE_OUT }}
            >
              {step ? (
                <StepPanel
                  step={step}
                  index={index}
                  total={value.steps.length}
                  dim={dim}
                  variables={variables}
                  readOnly={readOnly}
                  onChange={(next) => updateAt(index, next)}
                  onMove={(d) => {
                    const t = index + d;
                    if (t >= 0 && t < value.steps.length) reorder(index, t);
                  }}
                  onRemove={() => {
                    const rest = value.steps.filter((_, j) => j !== index);
                    setSteps(rest);
                    const next = rest[Math.min(index, rest.length - 1)];
                    if (next) pick(next.id);
                  }}
                />
              ) : (
                <p className="grid min-h-24 place-items-center text-center text-sm text-background/65">
                  {value.steps.length ? "Elige un paso para verlo aquí." : "Agrega el primer paso para empezar."}
                </p>
              )}
            </motion.div>
          </AnimatePresence>
          <div aria-live="polite" className="mt-6 border-t border-background/10 pt-4">
            {problems.length ? (
              <>
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <CircleAlert aria-hidden className="size-4 shrink-0 text-[#f3d38a]" />
                  Falta completar
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-6 text-sm text-background/75">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="flex items-center gap-2 text-sm font-medium text-[#d9ef9f]">
                <CircleCheck aria-hidden className="size-4 shrink-0" />
                Todo completo: {value.steps.length} {value.steps.length === 1 ? "paso" : "pasos"} con responsable
              </p>
            )}
          </div>
          {onTest && (
            <Button
              type="button"
              className="mt-4 min-h-11 w-full rounded-full bg-primary text-[#191919] hover:bg-primary/90"
              onClick={onTest}
            >
              Probar antes de usar
            </Button>
          )}
        </aside>
      </div>
      {!readOnly && (
        <details className="mt-8 border-t border-border pt-5">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Datos y reglas (avanzado)
          </summary>
          <p className="my-4 text-sm text-muted-foreground">
            Para casos especiales: qué datos se piden, consultas a tablas y cuándo participa cada persona. No hace falta
            para un proceso sencillo.
          </p>
          <FlowEditor value={value} onChange={onChange} />
        </details>
      )}
    </div>
  );
}

function PathRow({
  step,
  n,
  dim,
  variables,
  picked,
  dimmed,
  focus,
  brk,
  canDrag,
  onPick,
  reduce,
}: {
  step: FlowStep;
  n: number;
  dim: PathDimension | null;
  variables: readonly FlowVariable[];
  picked: boolean;
  dimmed: boolean;
  focus: string | null;
  brk?: "split" | "join";
  canDrag: boolean;
  onPick: () => void;
  reduce: boolean;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: step.id,
    disabled: !canDrag,
  });
  const applies = dim ? appliesTo(step, dim) : [];
  const all = !!dim && applies.length === dim.options.length;
  const others = otherConditions(step, dim);
  const who = whoText(step);
  const sub = [who ?? null, others.length ? `y además ${others.map((c) => conditionText(c, variables)).join(" y ")}` : null]
    .filter(Boolean)
    .join(" · ");
  const n0 = dim?.options.length ?? 0;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative", isDragging && "z-10")}
    >
      {brk ? (
        <p className="flex h-9 items-center gap-2.5 border-t border-border/60 pl-10 text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
          {brk === "split" ? <GitFork aria-hidden className="size-3.5" /> : <Merge aria-hidden className="size-3.5" />}
          {brk === "split" ? `Aquí se separa según ${dim!.label.toLowerCase()}` : "Aquí se vuelven a juntar"}
        </p>
      ) : null}
      <div
        id={`paso-${step.id}`}
        className={cn(
          "relative grid min-h-[50px] scroll-mt-32 items-center border-t border-border/60 transition-opacity duration-300",
          dimmed && !picked && "opacity-35",
          isDragging && "rounded-xl bg-card shadow-lift",
        )}
        style={{ gridTemplateColumns: "40px minmax(0,1fr)" }}
      >
        {picked ? (
          <motion.span
            layoutId="camino-elegido"
            aria-hidden
            transition={reduce ? { duration: 0 } : { duration: 0.4, ease: EASE_OUT }}
            className="absolute inset-0 -mx-1 rounded-xl bg-foreground"
          />
        ) : null}
        {canDrag ? (
          <button
            ref={setActivatorNodeRef}
            type="button"
            aria-label={`Mover paso ${n}`}
            className={cn(
              "group/asa relative grid size-10 cursor-grab place-items-center rounded-lg font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
              picked ? "text-background/60" : "text-muted-foreground",
            )}
            {...attributes}
            {...listeners}
          >
            <span className="group-hover/asa:hidden group-focus-visible/asa:hidden">{String(n).padStart(2, "0")}</span>
            <GripVertical aria-hidden className="hidden size-4 group-hover/asa:block group-focus-visible/asa:block" />
          </button>
        ) : (
          <span className={cn("relative text-center font-mono text-xs", picked ? "text-background/60" : "text-muted-foreground")}>
            {String(n).padStart(2, "0")}
          </span>
        )}
        <button
          type="button"
          onClick={onPick}
          aria-current={picked ? "step" : undefined}
          aria-label={`Paso ${n}: ${step.label || "sin nombre"}${dim ? `. Aplica para ${all ? "todos" : listJoin(applies)}` : ""}`}
          className={cn(
            "relative grid min-h-[50px] grid-cols-1 items-center rounded-xl text-left sm:grid-cols-[var(--camino-cols)] outline-none focus-visible:ring-2 focus-visible:ring-ring",
            picked ? "text-background" : "text-foreground",
          )}
          style={{ "--camino-cols": `minmax(0,1fr) 132px${n0 ? ` repeat(${n0}, ${COL}px)` : ""}` } as React.CSSProperties}
        >
          <span className="flex min-w-0 flex-col gap-0.5 py-1.5 pr-3">
            <span className="truncate text-sm font-medium" title={step.label}>
              {step.label.trim() || "Paso sin nombre"}
            </span>
            <span className={cn("truncate text-xs", picked ? "text-background/60" : "text-muted-foreground")}>
              {who === null ? (
                <span className={cn("inline-flex items-center gap-1", picked ? "text-[#f3d38a]" : "text-destructive")}>
                  <CircleAlert aria-hidden className="size-3" /> Falta elegir quién
                </span>
              ) : (
                sub
              )}
            </span>
            {dim ? (
              <span aria-hidden className="mt-1 flex items-center gap-1.5 sm:hidden">
                {dim.options.map((o) => (
                  <span
                    key={o}
                    className={cn(
                      "h-1.5 w-5 rounded-full",
                      applies.includes(o) ? "bg-primary" : picked ? "bg-background/20" : "bg-border",
                    )}
                  />
                ))}
                <span className={cn("ml-1 text-[11px]", picked ? "text-background/60" : "text-muted-foreground")}>
                  {all ? "Todos" : applies.map(shortOption).join(" · ")}
                </span>
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              "hidden items-center gap-1.5 text-xs sm:inline-flex",
              step.role === "FIRMANTE"
                ? picked
                  ? "font-medium text-[#d9ef9f]"
                  : "font-medium text-[#3f5c00]"
                : picked
                  ? "text-background/75"
                  : "text-muted-foreground",
            )}
          >
            {step.role === "FIRMANTE" ? <Signature aria-hidden className="size-3.5" /> : <CircleCheck aria-hidden className="size-3.5" />}
            {step.role === "FIRMANTE" ? "Firma" : "Revisa y aprueba"}
          </span>
          {dim ? (
            all ? (
              <span className="hidden items-center gap-2.5 px-4 sm:flex" style={{ gridColumn: `span ${n0}` }}>
                <motion.span
                  initial={reduce ? false : { scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: 0.7, ease: EASE_OUT, delay: reduce ? 0 : 0.15 + n * 0.025 }}
                  className="h-2 flex-1 origin-left rounded-full bg-primary"
                />
                <span className="sr-only">Aplica para todos</span>
              </span>
            ) : (
              dim.options.map((o) => {
                const on = applies.includes(o);
                return (
                  <span key={o} className="hidden place-items-center sm:grid">
                    {on ? (
                      <motion.span
                        initial={reduce ? false : { scale: 0 }}
                        animate={{ scale: 1 }}
                        transition={
                          reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 22, delay: 0.15 + n * 0.025 }
                        }
                        className={cn(
                          "size-3.5 rounded-full bg-primary",
                          picked ? "shadow-[0_0_0_3px_rgba(255,255,255,0.9)]" : "shadow-[0_0_0_4px_#f1f8df]",
                          focus === o && !picked && "shadow-[0_0_0_5px_#e2f1bd]",
                        )}
                      />
                    ) : (
                      <span className={cn("size-1.5 rounded-full", picked ? "bg-background/30" : "bg-border")} />
                    )}
                  </span>
                );
              })
            )
          ) : null}
        </button>
      </div>
    </li>
  );
}

const darkField =
  "h-11 w-full appearance-none rounded-xl border-0 bg-background/[0.08] px-3.5 text-sm text-background outline-none transition-colors placeholder:text-background/40 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-70 [&>option]:bg-background [&>option]:text-foreground";

function StepPanel({
  step,
  index,
  total,
  dim,
  variables,
  readOnly,
  onChange,
  onMove,
  onRemove,
}: {
  step: FlowStep;
  index: number;
  total: number;
  dim: PathDimension | null;
  variables: readonly FlowVariable[];
  readOnly: boolean;
  onChange: (next: FlowStep) => void;
  onMove: (d: number) => void;
  onRemove: () => void;
}) {
  const reduce = useReducedMotion();
  const base = React.useId();
  const applies = dim ? appliesTo(step, dim) : [];
  const all = !!dim && applies.length === dim.options.length;
  const others = otherConditions(step, dim);
  const dimKeys = dim ? new Set([dim.key]) : new Set<string>();
  const set = (changes: Partial<FlowStep>) => onChange({ ...step, ...changes });
  const ownOfDim = (step.when ?? []).filter((c) => !others.includes(c));
  const setOthers = (next: Condition[]) => {
    onChange(withWhen(step, [...ownOfDim, ...next]));
  };
  const otherVars = variables.filter((v) => !dimKeys.has(v.key) || v.type !== "select");
  const who = whoText(step);
  const subject =
    step.who.type === "lookup"
      ? "la persona de la tabla de consulta"
      : step.who.type === "ask"
        ? "la persona que se elija al enviar"
        : step.who.type === "initiator"
          ? "quien solicita"
          : (who ?? "alguien por elegir");
  const lead = dim && !all ? `Solo para ${listJoin(applies)}, ${subject}` : subject.charAt(0).toUpperCase() + subject.slice(1);
  const sentence = `${lead} ${actionVerb(step.role)} «${
    step.label.trim() || "este paso"
  }»${others.length ? `, si además ${others.map((c) => conditionText(c, variables)).join(" y ")}` : ""}.`;

  return (
    <div>
      <p className="text-xs text-background/55">
        Paso {index + 1} de {total}
      </p>
      <label className="mt-1.5 block">
        <span className="sr-only">Nombre del paso</span>
        <textarea
          value={step.label}
          readOnly={readOnly}
          rows={2}
          onChange={(e) => set({ label: e.target.value.replace(/\n/g, " ") })}
          className="w-full resize-none rounded-xl bg-transparent px-0 py-1 text-[21px] font-semibold leading-tight tracking-[-0.015em] outline-none transition-[background-color,padding] focus-visible:bg-background/[0.06] focus-visible:px-2"
        />
      </label>

      {dim ? (
        <fieldset className="mt-4">
          <legend className="text-xs text-background/55">Aplica para</legend>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {dim.options.map((o) => {
              const on = applies.includes(o);
              const last = on && applies.length === 1;
              return (
                <button
                  key={o}
                  type="button"
                  title={o}
                  aria-pressed={on}
                  disabled={readOnly || last}
                  onClick={() =>
                    onChange(withAppliesTo(step, dim, on ? applies.filter((x) => x !== o) : [...applies, o]))
                  }
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium outline-none transition-[background-color,color,box-shadow] duration-300 focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default",
                    on
                      ? "bg-primary text-[#191919]"
                      : "bg-background/[0.06] text-background/75 shadow-[inset_0_0_0_1px_rgba(255,255,255,.14)] hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,.35)]",
                  )}
                >
                  <AnimatePresence initial={false}>
                    {on ? (
                      <motion.span
                        initial={reduce ? false : { width: 0, opacity: 0 }}
                        animate={{ width: "auto", opacity: 1 }}
                        exit={reduce ? undefined : { width: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: EASE_OUT }}
                        className="inline-flex overflow-hidden"
                      >
                        <Check aria-hidden className="size-3" strokeWidth={2.5} />
                      </motion.span>
                    ) : null}
                  </AnimatePresence>
                  {shortOption(o)}
                </button>
              );
            })}
          </div>
          {!readOnly && (
            <p className="mt-2 text-xs leading-relaxed text-background/55">
              {all ? "Aplica para todos. " : ""}Marca los casos de «{dim.label}» que pasan por aquí.
            </p>
          )}
        </fieldset>
      ) : null}

      <div className="mt-5 grid grid-cols-2 gap-3">
        <div>
          <p className="text-xs text-background/55">Qué hace</p>
          <div className="mt-2 flex gap-1 rounded-full bg-background/[0.07] p-1">
            {(
              [
                ["REVISOR", "Revisa"],
                ["FIRMANTE", "Firma"],
              ] as const
            ).map(([role, label]) => (
              <button
                key={role}
                type="button"
                disabled={readOnly}
                aria-pressed={step.role === role}
                onClick={() => set({ role })}
                className="relative h-9 flex-1 rounded-full text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default"
              >
                {step.role === role ? (
                  <motion.span
                    layoutId="camino-rol"
                    transition={reduce ? { duration: 0 } : { duration: 0.35, ease: EASE_OUT }}
                    className="absolute inset-0 rounded-full bg-primary"
                  />
                ) : null}
                <span className={cn("relative", step.role === role ? "font-medium text-[#191919]" : "text-background/70")}>
                  {label}
                </span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor={`${base}-quien`} className="text-xs text-background/55">
            Quién responde
          </label>
          <select
            id={`${base}-quien`}
            disabled={readOnly}
            value={step.who.type}
            onChange={(e) => {
              const type = e.target.value;
              if (type === "initiator") set({ who: { type } });
              if (type === "ask") set({ who: { type, prompt: "¿Quién atiende este paso?" } });
              if (type === "fixed") set({ who: { type, signerId: "" } });
            }}
            className={cn(darkField, "mt-2")}
          >
            <option value="initiator">Quien solicita</option>
            <option value="fixed">Una persona</option>
            <option value="ask">Se elige al enviar</option>
            {step.who.type === "lookup" && <option value="lookup">Tabla de consulta</option>}
          </select>
        </div>
      </div>
      {step.who.type === "fixed" && !readOnly && (
        <div className="mt-3 rounded-2xl bg-background p-3 text-foreground">
          <PersonPicker
            value={step.who.signerId ? step.who : null}
            onChange={(person) =>
              set({
                who: { type: "fixed", signerId: person?.signerId ?? "", name: person?.name, email: person?.email },
              })
            }
          />
        </div>
      )}
      {step.who.type === "ask" && (
        <label className="mt-3 block">
          <span className="text-xs text-background/55">Pregunta para quien envía</span>
          <input
            value={step.who.prompt}
            readOnly={readOnly}
            onChange={(e) => set({ who: { type: "ask", prompt: e.target.value } })}
            className={cn(darkField, "mt-2")}
          />
        </label>
      )}
      {step.who.type === "lookup" && (
        <p className="mt-3 text-xs leading-relaxed text-background/55">
          La persona sale de una tabla de consulta. La consulta se cambia en «Datos y reglas (avanzado)».
        </p>
      )}

      {(others.length > 0 || (!readOnly && otherVars.length > 0)) && (
        <div className="mt-5">
          <p className="text-xs text-background/55">{dim ? "Otras condiciones" : "Cuándo aplica"}</p>
          {others.length === 0 ? (
            <p className="mt-2 text-sm text-background/75">{dim ? "Ninguna" : "Siempre"}</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {others.map((c, ci) => (
                <ConditionEditor
                  key={ci}
                  c={c}
                  variables={otherVars}
                  readOnly={readOnly}
                  onChange={(next) => setOthers(others.map((x, j) => (j === ci ? next : x)))}
                  onRemove={() => setOthers(others.filter((_, j) => j !== ci))}
                />
              ))}
            </ul>
          )}
          {!readOnly && otherVars.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const v = otherVars[0]!;
                setOthers([...others, { variable: v.key, op: opsFor(v.type)[0]!, value: "" }]);
              }}
              className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm text-background/80 outline-none transition-colors hover:bg-background/10 focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Plus aria-hidden className="size-3.5" />
              {others.length ? "Otra condición" : dim ? "Agregar otra condición" : "Solo en algunos casos"}
            </button>
          )}
        </div>
      )}

      <div className="mt-5 rounded-2xl bg-primary/10 p-4 shadow-[inset_0_0_0_1px_rgba(132,189,0,.28)]">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-[#d9ef9f]">
          <PenLine aria-hidden className="size-3.5" /> Así se lee
        </p>
        <p className="mt-1.5 text-[15px] leading-relaxed">{sentence}</p>
      </div>

      {!readOnly && (
        <div className="mt-4 flex items-center gap-1">
          <button
            type="button"
            aria-label={`Subir paso ${index + 1}`}
            disabled={index === 0}
            onClick={() => onMove(-1)}
            className="grid size-11 place-items-center rounded-full outline-none transition-colors hover:bg-background/10 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-30"
          >
            <ArrowUp className="size-4" />
          </button>
          <button
            type="button"
            aria-label={`Bajar paso ${index + 1}`}
            disabled={index === total - 1}
            onClick={() => onMove(1)}
            className="grid size-11 place-items-center rounded-full outline-none transition-colors hover:bg-background/10 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-30"
          >
            <ArrowDown className="size-4" />
          </button>
          <button
            type="button"
            aria-label={`Eliminar paso ${index + 1}`}
            onClick={onRemove}
            className="ml-auto inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-sm text-background/75 outline-none transition-colors hover:bg-[#a33b1f]/30 hover:text-background focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Trash2 className="size-4" /> Quitar
          </button>
        </div>
      )}
    </div>
  );
}

function ConditionEditor({
  c,
  variables,
  readOnly,
  onChange,
  onRemove,
}: {
  c: Condition;
  variables: readonly FlowVariable[];
  readOnly: boolean;
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const v = variables.find((x) => x.key === c.variable);
  const ops = opsFor(v?.type ?? "text");
  const valueText = String(c.value);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5 rounded-2xl bg-background/[0.05] p-2">
      <select
        aria-label="Dato de la condición"
        disabled={readOnly}
        value={c.variable}
        onChange={(e) => {
          const nv = variables.find((x) => x.key === e.target.value);
          onChange({ variable: e.target.value, op: opsFor(nv?.type ?? "text")[0]!, value: "" });
        }}
        className={cn(darkField, "h-10")}
      >
        {!v && <option value={c.variable}>{c.variable}</option>}
        {variables.map((x) => (
          <option key={x.key} value={x.key}>
            {x.label || x.key}
          </option>
        ))}
      </select>
      {!readOnly ? (
        <button
          type="button"
          aria-label="Quitar esta condición"
          onClick={onRemove}
          className="grid size-10 place-items-center rounded-full text-background/70 outline-none hover:bg-background/10 focus-visible:ring-2 focus-visible:ring-primary"
        >
          <X className="size-4" />
        </button>
      ) : (
        <span />
      )}
      <div className="col-span-2 grid grid-cols-[auto_minmax(0,1fr)] gap-1.5">
        <select
          aria-label="Comparación"
          disabled={readOnly}
          value={c.op}
          onChange={(e) => onChange({ ...c, op: e.target.value as Op })}
          className={cn(darkField, "h-10 w-auto pr-3")}
        >
          {ops.map((o) => (
            <option key={o} value={o}>
              {OP_LABEL[o]}
            </option>
          ))}
        </select>
        {v?.type === "select" ? (
          <select
            aria-label="Valor"
            disabled={readOnly}
            value={valueText}
            onChange={(e) => onChange({ ...c, value: e.target.value })}
            className={cn(darkField, "h-10")}
          >
            <option value="">Elige…</option>
            {(v.options ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-label="Valor"
            readOnly={readOnly}
            type={v?.type === "number" ? "number" : v?.type === "date" ? "date" : "text"}
            value={valueText}
            onChange={(e) =>
              onChange({
                ...c,
                value: v?.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value,
              })
            }
            className={cn(darkField, "h-10")}
          />
        )}
      </div>
    </li>
  );
}
