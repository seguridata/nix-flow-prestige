"use client";

import { useState } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2, X } from "lucide-react";

import { chip, EditRow, PartTitle, pillButton, roundButton, RowChevron } from "@/components/formats/edit-row";
import { LookupWhoEditor } from "@/components/formats/flow-editor";
import { PersonPicker } from "@/components/formats/person-picker";
import { Accordion, ControlInput, ControlSelect, FichaRow, Segmented } from "@/components/new/ficha";
import {
  allVariables,
  BUILTIN_LOOKUP_SOURCES,
  newId,
  OP_LABEL,
  opsFor,
  type Condition,
  type Flow,
  type FlowStep,
  type FlowVariable,
  type Op,
  type Who,
} from "@/libs/flow";
import { appliesTo, listJoin, otherConditions, pathDimension, shortOption, withAppliesTo, withWhen, type PathDimension } from "@/libs/flow-paths";
import type { LookupTableSummary } from "@/libs/lookup";
import { cn } from "@/libs/utils";
import { fetchLookupTables } from "@/services/lookup-tables-service";

const WHO_LABEL: Record<Who["type"], string> = {
  initiator: "Quien solicita",
  fixed: "Una persona fija",
  ask: "Se elige al usar el formato",
  lookup: "Según una tabla de consulta",
};

/** Quién hace el paso, en una línea. `null`: falta elegirlo o completarlo. */
function whoText(who: Who): string | null {
  if (who.type === "fixed") return who.signerId.trim() ? who.name || who.email || who.signerId : null;
  if (who.type === "ask") return who.prompt.trim() ? WHO_LABEL.ask : null;
  if (who.type === "lookup") return who.query.table && who.person.signerId.trim() && who.prompt.trim() ? WHO_LABEL.lookup : null;
  return WHO_LABEL.initiator;
}

/** Columnas de la tabla: en espacios angostos solo número, paso y flecha; los casos bajan a una línea de puntos. */
const columns = (n: number): React.CSSProperties =>
  ({
    "--paso": `32px minmax(0,1fr) repeat(${n},56px) 44px`,
    "--paso-ancho": `32px minmax(0,2.3fr) minmax(0,1fr) repeat(${n},78px) 44px`,
  }) as React.CSSProperties;
const grid = "grid grid-cols-[32px_minmax(0,1fr)_44px] items-center gap-x-2 @2xl:[grid-template-columns:var(--paso)] @4xl:[grid-template-columns:var(--paso-ancho)]";

/**
 * «Quién firma» como tabla: un renglón por paso y, si el formato tiene una lista que separa casos (p. ej. el tipo de
 * gasto), una columna por caso con un punto donde el paso aplica. Tocar el paso abre su ficha ahí mismo.
 */
export function FormatRoute({ value, onChange, titleId, headingRef }: { value: Flow; onChange: (f: Flow) => void; titleId: string; headingRef?: React.Ref<HTMLHeadingElement> }) {
  const [open, setOpen] = useState<string | null>(null);
  const tablesQuery = useQuery({ queryKey: ["lookup-tables"], queryFn: fetchLookupTables, staleTime: 30_000 });
  const dim = pathDimension(value);
  const options = dim?.options ?? [];
  const variables = allVariables(value);

  const setSteps = (steps: FlowStep[]) => onChange({ ...value, steps });
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= value.steps.length) return;
    const next = [...value.steps];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setSteps(next);
  };
  const add = () => {
    const id = newId("paso");
    setSteps([...value.steps, { id, label: "", who: { type: "ask", prompt: "" }, role: "FIRMANTE" }]);
    setOpen(id);
    requestAnimationFrame(() => document.getElementById(`fila-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = value.steps.map((s) => s.id);
    move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
  };

  return (
    <div style={columns(options.length)}>
      <PartTitle
        id={titleId}
        headingRef={headingRef}
        title="Quién firma"
        text={
          dim
            ? `Un punto verde indica que el paso aplica a ese caso de «${dim.label}». Toca un paso para editarlo.`
            : "Cada renglón es un paso, en orden. Toca un paso para editarlo."
        }
        action={
          <button type="button" className={pillButton} onClick={add}>
            <Plus className="size-4" strokeWidth={1.9} aria-hidden /> Agregar paso
          </button>
        }
      />
      <div className={cn(grid, "min-h-11 items-end border-b border-foreground pb-2.5 text-[13px] text-muted-foreground")}>
        <span />
        <span>Paso</span>
        <span className="hidden @4xl:block">Quién</span>
        {options.map((o) => (
          <span key={o} title={o} className="hidden text-center @2xl:block">
            <span className="block break-words text-[13px] font-semibold leading-tight text-foreground">{shortOption(o)}</span>
            <span className="text-xs tabular-nums">{value.steps.filter((s) => appliesTo(s, dim!).includes(o)).length}</span>
          </span>
        ))}
        <span />
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
        onDragEnd={onDragEnd}
        accessibility={{
          screenReaderInstructions: {
            draggable: "Para mover, pulsa Espacio, usa las flechas arriba y abajo, y pulsa Espacio otra vez para soltar o Escape para cancelar.",
          },
        }}
      >
        <SortableContext items={value.steps.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <ol aria-label="Pasos del formato">
            {value.steps.map((s, i) => (
              <StepRow
                key={s.id}
                step={s}
                index={i}
                total={value.steps.length}
                dim={dim}
                variables={variables}
                tables={tablesQuery.data ?? []}
                tablesError={tablesQuery.isError}
                onRetryTables={() => void tablesQuery.refetch()}
                open={open === s.id}
                onToggle={() => setOpen(open === s.id ? null : s.id)}
                onChange={(next) => setSteps(value.steps.map((x) => (x.id === s.id ? next : x)))}
                onMove={(d) => move(i, i + d)}
                onRemove={() => {
                  setSteps(value.steps.filter((x) => x.id !== s.id));
                  setOpen(null);
                }}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
    </div>
  );
}

function StepRow({
  step,
  index,
  total,
  dim,
  variables,
  tables,
  tablesError,
  onRetryTables,
  open,
  onToggle,
  onChange,
  onMove,
  onRemove,
}: {
  step: FlowStep;
  index: number;
  total: number;
  dim: PathDimension | null;
  /** Datos del formulario y calculados: sirven en las condiciones y alimentan las consultas. */
  variables: FlowVariable[];
  tables: LookupTableSummary[];
  tablesError: boolean;
  onRetryTables: () => void;
  open: boolean;
  onToggle: () => void;
  onChange: (s: FlowStep) => void;
  onMove: (d: -1 | 1) => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: step.id, disabled: total < 2 });
  const applies = dim ? appliesTo(step, dim) : [];
  const others = otherConditions(step, dim);
  const who = whoText(step.who);
  const name = step.label.trim() || `Paso ${n}`;
  const conditionsText = others.map((c) => `${variables.find((v) => v.key === c.variable)?.label || c.variable} ${OP_LABEL[c.op]} ${String(c.value) || "…"}`).join(" y ");
  const toggleCase = (o: string) => dim && onChange(withAppliesTo(step, dim, applies.includes(o) ? applies.filter((x) => x !== o) : [...applies, o]));

  return (
    <EditRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      open={open}
      className={cn(isDragging && "z-10 rounded-[14px] bg-background shadow-lift")}
      editor={
        <StepEditor
          step={step}
          index={index}
          total={total}
          dim={dim}
          applies={applies}
          others={others}
          variables={variables}
          tables={tables}
          tablesError={tablesError}
          onRetryTables={onRetryTables}
          onToggleCase={toggleCase}
          onChange={onChange}
          onMove={onMove}
          onRemove={onRemove}
        />
      }
    >
      <div id={`fila-${step.id}`} className={cn(grid, "min-h-[50px]")}>
        <button
          ref={setActivatorNodeRef}
          type="button"
          aria-label={`Mover el paso ${n}`}
          disabled={total < 2}
          className="group/asa -ml-2 grid h-11 w-10 cursor-grab place-items-center rounded-lg text-sm tabular-nums text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink active:cursor-grabbing disabled:cursor-default"
          {...attributes}
          {...listeners}
        >
          <span className="group-enabled/asa:group-hover/asa:hidden group-focus-visible/asa:hidden">{n}</span>
          <GripVertical aria-hidden className="hidden size-4 group-enabled/asa:group-hover/asa:block group-focus-visible/asa:block" />
        </button>
        <button type="button" aria-expanded={open} onClick={onToggle} className="min-w-0 rounded-[10px] py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink">
          <span className="block break-words text-base font-medium leading-snug">
            {step.label.trim() || <span className="text-destructive">Falta el nombre</span>}
            {step.role === "REVISOR" ? <span className="font-normal text-muted-foreground">&nbsp;·&nbsp;revisa</span> : null}
          </span>
          <span className={cn("block text-sm @4xl:hidden", who ? "text-muted-foreground" : "text-destructive")}>{who ?? "Falta completar quién"}</span>
          {others.length ? <span className="block text-sm text-muted-foreground">Solo si {conditionsText}</span> : null}
          {dim ? (
            <span className="mt-1 block text-sm text-muted-foreground @2xl:hidden">{applies.length === dim.options.length ? "En todos los casos" : listJoin(applies.map(shortOption))}</span>
          ) : null}
        </button>
        <span className={cn("hidden min-w-0 break-words pr-2 text-sm @4xl:block", who ? "text-muted-foreground" : "text-destructive")}>{who ?? "Falta completar"}</span>
        {dim?.options.map((o) => {
          const on = applies.includes(o);
          return (
            <span key={o} className="hidden justify-center @2xl:flex">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={`«${name}» aplica para ${o}`}
                title={on && applies.length === 1 ? "Un paso debe aplicar al menos a un caso" : undefined}
                disabled={on && applies.length === 1}
                onClick={() => toggleCase(o)}
                className="group/punto grid size-11 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink"
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-3 rounded-full transition-[transform,background-color,box-shadow] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-enabled/punto:group-hover/punto:scale-150",
                    on ? "scale-[1.35] bg-primary" : "shadow-[inset_0_0_0_1.5px_#858d87]",
                  )}
                />
              </button>
            </span>
          );
        })}
        <button type="button" tabIndex={-1} aria-hidden onClick={onToggle} className="rounded-full hover:bg-foreground/[0.06]">
          <RowChevron open={open} />
        </button>
      </div>
    </EditRow>
  );
}

function StepEditor({
  step,
  index,
  total,
  dim,
  applies,
  others,
  variables,
  tables,
  tablesError,
  onRetryTables,
  onToggleCase,
  onChange,
  onMove,
  onRemove,
}: {
  step: FlowStep;
  index: number;
  total: number;
  dim: PathDimension | null;
  applies: string[];
  others: Condition[];
  variables: FlowVariable[];
  tables: LookupTableSummary[];
  tablesError: boolean;
  onRetryTables: () => void;
  onToggleCase: (option: string) => void;
  onChange: (s: FlowStep) => void;
  onMove: (d: -1 | 1) => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const id = `paso-${step.id}`;
  const who = step.who;
  // La consulta es larga: solo empieza abierta cuando falta completarla.
  const [queryOpen, setQueryOpen] = useState(whoText(who) === null);
  // La pregunta de respaldo se conserva al pasar entre «se elige» y «según una tabla».
  const prompt = who.type === "ask" || who.type === "lookup" ? who.prompt : "";
  const setWho = (type: Who["type"]) => {
    if (type === who.type) return;
    const next: Who =
      type === "initiator"
        ? { type }
        : type === "fixed"
          ? { type, signerId: "" }
          : type === "ask"
            ? { type, prompt }
            : { type, query: { table: "", match: [] }, person: { signerId: "" }, prompt };
    if (type === "lookup") setQueryOpen(true);
    onChange({ ...step, who: next });
  };
  const ownOfDim = (step.when ?? []).filter((c) => !others.includes(c));
  const setOthers = (next: Condition[]) => onChange(withWhen(step, [...ownOfDim, ...next]));
  // Los casos de la tabla ya se marcan con puntos: aquí solo van los demás datos.
  const free = variables.filter((v) => v.key !== dim?.key);

  return (
    <>
      <FichaRow label="Nombre del paso" htmlFor={`${id}-n`}>
        <ControlInput id={`${id}-n`} autoFocus={!step.label} value={step.label} placeholder="Ej. Autoriza el jefe directo" onChange={(e) => onChange({ ...step, label: e.target.value })} />
      </FichaRow>
      <FichaRow label="Quién" htmlFor={`${id}-q`}>
        <div className="space-y-2.5">
          <ControlSelect id={`${id}-q`} value={who.type} onChange={(e) => setWho(e.target.value as Who["type"])}>
            {(Object.keys(WHO_LABEL) as Who["type"][]).map((t) => (
              <option key={t} value={t}>
                {WHO_LABEL[t]}
              </option>
            ))}
          </ControlSelect>
          {who.type === "fixed" ? (
            <PersonPicker
              ficha
              label={`Persona del paso ${n}`}
              value={who.signerId ? { signerId: who.signerId, name: who.name, email: who.email } : null}
              onChange={(p) => onChange({ ...step, who: { type: "fixed", signerId: p?.signerId ?? "", name: p?.name, email: p?.email } })}
            />
          ) : null}
          {who.type === "ask" ? (
            <ControlInput
              aria-label="Qué se le pregunta a quien usa el formato"
              placeholder="Qué se le pregunta. Ej. ¿Quién es tu jefe directo?"
              value={who.prompt}
              onChange={(e) => onChange({ ...step, who: { type: "ask", prompt: e.target.value } })}
            />
          ) : null}
        </div>
      </FichaRow>
      {who.type === "lookup" ? (
        <Accordion
          title="Consulta a la tabla"
          summary={who.query.table ? `«${tables.find((t) => t.key === who.query.table)?.name ?? who.query.table}», ${who.query.match.length} ${who.query.match.length === 1 ? "condición" : "condiciones"}` : "Falta elegir la tabla"}
          open={queryOpen}
          onOpenChange={setQueryOpen}
        >
          <div className="py-3">
            <LookupWhoEditor
              index={index}
              who={who}
              tables={tables}
              tablesError={tablesError}
              onRetryTables={onRetryTables}
              sources={[...BUILTIN_LOOKUP_SOURCES, ...variables.map((v) => ({ key: v.key, label: v.label || v.key }))]}
              onChange={(w) => onChange({ ...step, who: w })}
            />
          </div>
        </Accordion>
      ) : null}
      <FichaRow label="Qué hace">
        <Segmented
          label={`Qué hace en el paso ${n}`}
          value={step.role}
          options={[
            { value: "FIRMANTE", label: "Firma" },
            { value: "REVISOR", label: "Revisa y aprueba" },
          ]}
          onChange={(role) => onChange({ ...step, role })}
        />
      </FichaRow>
      {dim ? (
        <FichaRow label="Aplica para" hint={dim.label}>
          <div className="flex flex-wrap gap-2">
            {dim.options.map((o) => {
              const on = applies.includes(o);
              return (
                <button key={o} type="button" aria-pressed={on} title={o} disabled={on && applies.length === 1} onClick={() => onToggleCase(o)} className={chip(on)}>
                  {shortOption(o)}
                </button>
              );
            })}
          </div>
        </FichaRow>
      ) : null}
      {free.length > 0 || others.length > 0 ? (
        <FichaRow label="Solo en algunos casos" hint={others.length > 1 ? "Deben cumplirse todas" : undefined}>
          <div className="space-y-2.5">
            {others.map((c, i) => (
              <ConditionRow key={i} c={c} n={i + 1} variables={free} onChange={(next) => setOthers(others.map((x, j) => (j === i ? next : x)))} onRemove={() => setOthers(others.filter((_, j) => j !== i))} />
            ))}
            {free[0] ? (
              <button type="button" className={pillButton} onClick={() => setOthers([...others, { variable: free[0]!.key, op: opsFor(free[0]!.type)[0]!, value: "" }])}>
                <Plus className="size-4" strokeWidth={1.9} aria-hidden /> {others.length ? "Agregar otra condición" : "Agregar una condición"}
              </button>
            ) : null}
          </div>
        </FichaRow>
      ) : null}
      <div className="flex items-center gap-1 pt-1">
        <button type="button" className={roundButton} aria-label={`Subir el paso ${n}`} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp className="size-[18px]" strokeWidth={1.75} aria-hidden />
        </button>
        <button type="button" className={roundButton} aria-label={`Bajar el paso ${n}`} disabled={index === total - 1} onClick={() => onMove(1)}>
          <ArrowDown className="size-[18px]" strokeWidth={1.75} aria-hidden />
        </button>
        <button type="button" className={cn(pillButton, "ml-auto")} disabled={total < 2} onClick={onRemove}>
          <Trash2 className="size-4" strokeWidth={1.75} aria-hidden /> Quitar paso
        </button>
      </div>
    </>
  );
}

function ConditionRow({ c, n, variables, onChange, onRemove }: { c: Condition; n: number; variables: FlowVariable[]; onChange: (c: Condition) => void; onRemove: () => void }) {
  const v = variables.find((x) => x.key === c.variable);
  const text = String(c.value);
  const missing = text.trim() === "";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_44px] items-center gap-2 @2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_44px]">
      <ControlSelect
        aria-label={`Dato de la condición ${n}`}
        value={c.variable}
        onChange={(e) => onChange({ variable: e.target.value, op: opsFor(variables.find((x) => x.key === e.target.value)?.type ?? "text")[0]!, value: "" })}
      >
        {v ? null : <option value={c.variable}>{c.variable} (ya no existe)</option>}
        {variables.map((x) => (
          <option key={x.key} value={x.key}>
            {x.label || x.key}
          </option>
        ))}
      </ControlSelect>
      <button type="button" className={cn(roundButton, "@2xl:order-last")} aria-label={`Quitar la condición ${n}`} onClick={onRemove}>
        <X className="size-[18px]" strokeWidth={1.75} aria-hidden />
      </button>
      <ControlSelect aria-label={`Comparación de la condición ${n}`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Op })}>
        {opsFor(v?.type ?? "text").map((o) => (
          <option key={o} value={o}>
            {OP_LABEL[o]}
          </option>
        ))}
      </ControlSelect>
      <div className="col-start-1 @2xl:col-start-auto">
        {v?.type === "select" ? (
          <ControlSelect aria-label={`Valor de la condición ${n}`} aria-invalid={missing} value={text} onChange={(e) => onChange({ ...c, value: e.target.value })}>
            <option value="">Elige…</option>
            {(v.options ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </ControlSelect>
        ) : (
          <ControlInput
            aria-label={`Valor de la condición ${n}`}
            aria-invalid={missing}
            type={v?.type === "number" ? "number" : v?.type === "date" ? "date" : "text"}
            value={text}
            onChange={(e) => onChange({ ...c, value: v?.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value })}
          />
        )}
      </div>
    </div>
  );
}
