"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";

import { EditRow, PartTitle, pillButton, RowChevron } from "@/components/formats/edit-row";
import { DependsOnEditor, DerivedCard } from "@/components/formats/flow-editor";
import { Accordion, addClass, ControlInput, ControlSelect, FichaRow, Segmented } from "@/components/new/ficha";
import { allVariables, pruneDependencies, slugKey, VAR_TYPE_LABEL, type DerivedVariable, type Flow, type FlowVariable, type VarType } from "@/libs/flow";
import { columnKeyFrom } from "@/libs/lookup";
import { fetchLookupTables } from "@/services/lookup-tables-service";

/** Lo que conviene saber de un dato sin abrirlo. */
function detail(v: FlowVariable, all: readonly FlowVariable[]): string {
  if (v.type !== "select") return "";
  const n = v.options?.filter((o) => o.trim()).length ?? 0;
  const parent = v.dependsOn ? all.find((x) => x.key === v.dependsOn!.variable) : undefined;
  return `${n} ${n === 1 ? "opción" : "opciones"}${parent ? ` según «${parent.label || parent.key}»` : ""}`;
}

/** «Datos que se piden»: un renglón por dato; al tocarlo se abre su ficha. Lo calculado desde tablas queda guardado abajo. */
export function FormatFields({ value, onChange, titleId, headingRef }: { value: Flow; onChange: (f: Flow) => void; titleId: string; headingRef?: React.Ref<HTMLHeadingElement> }) {
  const [open, setOpen] = useState<string | null>(null);
  const tablesQuery = useQuery({ queryKey: ["lookup-tables"], queryFn: fetchLookupTables, staleTime: 30_000 });
  const tables = tablesQuery.data ?? [];
  const derived = value.derived ?? [];

  const setVars = (variables: FlowVariable[]) => onChange({ ...value, variables: pruneDependencies(variables) });
  const patch = (key: string, next: Partial<FlowVariable>) => setVars(value.variables.map((x) => (x.key === key ? { ...x, ...next } : x)));
  const setDerived = (next: DerivedVariable[]) => onChange({ ...value, derived: next.length ? next : undefined });
  /** Las condiciones que dependían de un dato que se quita ya no tienen sentido. */
  const stepsWithout = (key: string) => value.steps.map((s) => ({ ...s, when: s.when?.filter((c) => c.variable !== key) }));

  function add() {
    const key = slugKey(`dato ${value.variables.length + 1}`, value.variables.map((x) => x.key));
    setVars([...value.variables, { key, label: "", type: "text", required: true }]);
    setOpen(key);
  }

  return (
    <>
      <PartTitle id={titleId} headingRef={headingRef} title="Datos que se piden" text="Los llena quien usa el formato. Rellenan el documento y deciden a quién más se envía." />
      {value.variables.length > 0 ? (
        <ul className="border-t border-foreground">
          {value.variables.map((v) => {
            const on = open === v.key;
            const id = `dato-${v.key}`;
            return (
              <EditRow
                key={v.key}
                open={on}
                editor={
                  <>
                    <FichaRow label="Nombre" htmlFor={`${id}-n`}>
                      <ControlInput id={`${id}-n`} autoFocus={!v.label} value={v.label} placeholder="Ej. Días de vacaciones" onChange={(e) => patch(v.key, { label: e.target.value })} />
                    </FichaRow>
                    <FichaRow label="Tipo" htmlFor={`${id}-t`}>
                      <ControlSelect id={`${id}-t`} value={v.type} onChange={(e) => patch(v.key, { type: e.target.value as VarType })}>
                        {(Object.keys(VAR_TYPE_LABEL) as VarType[]).map((t) => (
                          <option key={t} value={t}>
                            {VAR_TYPE_LABEL[t]}
                          </option>
                        ))}
                      </ControlSelect>
                    </FichaRow>
                    {v.type === "select" ? (
                      <FichaRow label="Opciones" hint="Separadas por coma" htmlFor={`${id}-o`}>
                        <ControlInput
                          id={`${id}-o`}
                          placeholder="Vacaciones, Permiso, Incapacidad"
                          value={(v.options ?? []).join(", ")}
                          onChange={(e) => patch(v.key, { options: e.target.value.split(",").map((o) => o.trimStart()) })}
                          onBlur={(e) => patch(v.key, { options: e.target.value.split(",").map((o) => o.trim()).filter(Boolean) })}
                        />
                        <DependsOnEditor variable={v} all={value.variables} onChange={(nv) => setVars(value.variables.map((x) => (x.key === v.key ? nv : x)))} />
                      </FichaRow>
                    ) : null}
                    <FichaRow label="¿Es obligatorio?">
                      <Segmented
                        label="¿Es obligatorio?"
                        value={v.required ? "si" : "no"}
                        options={[
                          { value: "si", label: "Sí" },
                          { value: "no", label: "No" },
                        ]}
                        onChange={(r) => patch(v.key, { required: r === "si" })}
                      />
                    </FichaRow>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        className={pillButton}
                        onClick={() => {
                          onChange({ ...value, variables: pruneDependencies(value.variables.filter((x) => x.key !== v.key)), steps: stepsWithout(v.key) });
                          setOpen(null);
                        }}
                      >
                        <Trash2 className="size-4" strokeWidth={1.75} aria-hidden /> Quitar dato
                      </button>
                    </div>
                  </>
                }
              >
                <button
                  type="button"
                  aria-expanded={on}
                  onClick={() => setOpen(on ? null : v.key)}
                  className="grid min-h-14 w-full grid-cols-[minmax(0,1fr)_44px] items-center gap-x-4 rounded-[14px] text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink @2xl:grid-cols-[minmax(0,1.5fr)_130px_minmax(0,1fr)_96px_44px]"
                >
                  <span className="min-w-0 py-2">
                    <span className="block break-words text-base font-medium">{v.label.trim() || <span className="text-destructive">Falta el nombre</span>}</span>
                    <span className="block text-sm text-muted-foreground @2xl:hidden">
                      {VAR_TYPE_LABEL[v.type]}. {v.required ? "Obligatorio" : "Opcional"}
                    </span>
                  </span>
                  <span className="hidden text-sm text-muted-foreground @2xl:block">{VAR_TYPE_LABEL[v.type]}</span>
                  <span className="hidden truncate text-sm text-muted-foreground @2xl:block">{detail(v, value.variables)}</span>
                  <span className="hidden text-sm text-muted-foreground @2xl:block">{v.required ? "Obligatorio" : "Opcional"}</span>
                  <RowChevron open={on} />
                </button>
              </EditRow>
            );
          })}
        </ul>
      ) : null}
      <button type="button" onClick={add} className={`${addClass} mb-6 mt-4`}>
        <Plus className="size-4" strokeWidth={1.9} aria-hidden /> Agregar un dato
      </button>

      <Accordion
        title="Datos calculados desde una tabla"
        summary={derived.length ? derived.map((d) => d.label || "Sin nombre").join(", ") : "Ninguno. El sistema los busca solo al crear la solicitud, por ejemplo el límite de un área."}
      >
        <div className="space-y-3 py-4">
          {tablesQuery.isError ? (
            <p role="alert" className="flex flex-wrap items-center gap-3 text-[15px]">
              No se pudieron cargar las tablas de consulta.
              <button type="button" className={pillButton} onClick={() => void tablesQuery.refetch()}>
                Reintentar
              </button>
            </p>
          ) : null}
          {derived.length ? (
            <ul className="space-y-3">
              {derived.map((d, i) => (
                <DerivedCard
                  key={d.key}
                  index={i}
                  item={d}
                  inputVariables={value.variables}
                  tables={tables}
                  onChange={(next) => setDerived(derived.map((x, j) => (j === i ? next : x)))}
                  onRemove={() => {
                    const rest = derived.filter((_, j) => j !== i);
                    onChange({ ...value, derived: rest.length ? rest : undefined, steps: stepsWithout(d.key) });
                  }}
                />
              ))}
            </ul>
          ) : null}
          {!tablesQuery.isLoading && !tablesQuery.isError && tables.length === 0 ? (
            <p className="text-[15px] text-muted-foreground">
              Aún no hay tablas de consulta. Crea una en{" "}
              <Link href={"/tablas-consulta" as never} className="font-medium text-foreground underline underline-offset-4">
                Tablas de consulta
              </Link>
              .
            </p>
          ) : (
            <button
              type="button"
              className={addClass}
              disabled={tables.length === 0}
              onClick={() => {
                const key = columnKeyFrom(`calculada ${derived.length + 1}`, allVariables(value).map((x) => x.key));
                setDerived([...derived, { key, label: "", type: "text", query: { table: "", match: [] }, column: "", onMiss: "empty" }]);
              }}
            >
              <Plus className="size-4" strokeWidth={1.9} aria-hidden /> Agregar un dato calculado
            </button>
          )}
        </div>
      </Accordion>
    </>
  );
}
