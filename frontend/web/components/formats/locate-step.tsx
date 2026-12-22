"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";

import { EditRow, pillButton, RowChevron } from "@/components/formats/edit-row";
import { PdfSurface, useContainerWidth } from "@/components/formats/pdf-surface";
import { ControlInput, ControlSelect, FichaRow, Segmented } from "@/components/new/ficha";
import { Pager } from "@/components/new/pdf-preview";
import type { Flow } from "@/libs/flow";
import { placeField } from "@/libs/format-draft";
import { cn } from "@/libs/utils";
import type { FormatField } from "@/services/formats-service";

const PREFILLS: { value: NonNullable<FormatField["prefill"]> | ""; label: string }[] = [
  { value: "", label: "Lo escribe quien usa el formato" },
  { value: "user.name", label: "Nombre de quien solicita" },
  { value: "user.email", label: "Correo de quien solicita" },
  { value: "today", label: "Fecha de hoy" },
];

/** «Ubicar datos»: los datos a un lado y la hoja al otro. Se elige un dato y se dibuja su lugar en la hoja. */
export function LocateStep({
  flow,
  cleanFields,
  fields,
  setFields,
  placing,
  setPlacing,
  page,
  setPage,
  pages,
  setPages,
  pdfSource,
  onGoToFields,
}: {
  flow: Flow;
  cleanFields: FormatField[];
  fields: FormatField[];
  setFields: (v: FormatField[]) => void;
  placing: string | null;
  setPlacing: (v: string | null) => void;
  page: number;
  setPage: (v: number) => void;
  pages: number;
  setPages: (v: number) => void;
  pdfSource: string | File | null;
  onGoToFields: () => void;
}) {
  const { ref, width } = useContainerWidth(680);
  const [open, setOpen] = useState<string | null>(null);
  const placingVar = flow.variables.find((v) => v.key === placing) ?? null;
  const patch = (key: string, next: Partial<FormatField>) => setFields(fields.map((x) => (x.key === key ? { ...x, ...next } : x)));

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-9 @3xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
      {flow.variables.length === 0 ? (
        <div className="space-y-4 text-[15px] text-muted-foreground">
          <p>Primero agrega los datos que se piden.</p>
          <button type="button" className={pillButton} onClick={onGoToFields}>
            Ir a «Datos que se piden»
          </button>
        </div>
      ) : (
        <ul className="min-w-0 border-t border-foreground">
          {flow.variables.map((v) => {
            const f = cleanFields.find((x) => x.key === v.key);
            const adjustable = f && (v.type === "text" || v.type === "date");
            const name = v.label || v.key;
            const on = open === v.key && !!f;
            const active = placing === v.key;
            return (
              <EditRow
                key={v.key}
                open={on}
                editor={
                  f ? (
                    <>
                      {adjustable ? (
                        <FichaRow label="Valor inicial" htmlFor={`pf-${v.key}`}>
                          <ControlSelect id={`pf-${v.key}`} value={f.prefill ?? ""} onChange={(e) => patch(v.key, { prefill: (e.target.value || undefined) as FormatField["prefill"] })}>
                            {PREFILLS.filter((p) => v.type === "text" || p.value === "" || p.value === "today").map((p) => (
                              <option key={p.value} value={p.value}>
                                {p.label}
                              </option>
                            ))}
                          </ControlSelect>
                        </FichaRow>
                      ) : null}
                      <FichaRow label="Tamaño de letra" htmlFor={`ps-${v.key}`}>
                        <ControlInput
                          id={`ps-${v.key}`}
                          type="number"
                          min={6}
                          max={32}
                          value={f.fontSize ?? 11}
                          onChange={(e) => patch(v.key, { fontSize: Math.max(6, Math.min(32, Number(e.target.value) || 11)) })}
                        />
                      </FichaRow>
                      <FichaRow label="Alineación">
                        <Segmented
                          label={`Alineación de ${name}`}
                          value={f.align ?? "left"}
                          options={[
                            { value: "left", label: "Izquierda" },
                            { value: "center", label: "Centrado" },
                          ]}
                          onChange={(align) => patch(v.key, { align })}
                        />
                      </FichaRow>
                      <button
                        type="button"
                        className={pillButton}
                        onClick={() => {
                          setFields(fields.filter((x) => x.key !== v.key));
                          setOpen(null);
                        }}
                      >
                        <Trash2 className="size-4" strokeWidth={1.75} aria-hidden /> Quitar de la hoja
                      </button>
                    </>
                  ) : null
                }
              >
                <div className="flex min-h-16 items-center gap-1.5">
                  <span className="min-w-0 flex-1 py-2">
                    <span className="block break-words text-base font-medium leading-snug">{name}</span>
                    <span className="block text-sm text-muted-foreground">{f ? `En la página ${f.page}` : "No aparece en la hoja"}</span>
                  </span>
                  <button
                    type="button"
                    aria-pressed={active}
                    aria-label={`${f ? "Mover" : "Colocar"} «${name}»`}
                    onClick={() => {
                      setPlacing(active ? null : v.key);
                      if (f) setPage(f.page);
                    }}
                    className={cn(pillButton, "px-4", active && "bg-foreground text-background hover:bg-foreground")}
                  >
                    {active ? "Dibuja" : f ? "Mover" : "Colocar"}
                  </button>
                  {f ? (
                    <button type="button" aria-expanded={on} aria-label={`Ajustes de «${name}»`} onClick={() => setOpen(on ? null : v.key)} className="-mr-2.5 rounded-full outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-brand-green-ink">
                      <RowChevron open={on} />
                    </button>
                  ) : null}
                </div>
              </EditRow>
            );
          })}
        </ul>
      )}

      <div ref={ref} className="min-w-0 @3xl:sticky @3xl:top-24">
        {pdfSource ? (
          <>
            <p role="status" className={cn("mb-3 min-h-6 text-[15px]", placingVar ? "font-semibold" : "text-muted-foreground")}>
              {placingVar ? `Dibuja en la hoja el lugar de «${placingVar.label || placingVar.key}»` : "Elige un dato y dibuja su lugar en la hoja."}
            </p>
            <PdfSurface
              file={pdfSource}
              page={page}
              width={width}
              onPages={setPages}
              className="rounded-none border-0 shadow-[0_0_0_1px_rgb(25_25_25/0.08),0_40px_70px_-50px_rgb(25_25_25/0.6)]"
              onDraw={
                placingVar
                  ? (r) => {
                      setFields(placeField(fields, placingVar, { page, ...r }));
                      setPlacing(null);
                    }
                  : undefined
              }
            >
              {cleanFields
                .filter((f) => f.page === page)
                .map((f) => (
                  <span
                    key={f.key}
                    className={cn(
                      "pointer-events-none absolute flex items-center overflow-hidden rounded-[3px] px-1 text-[11px] font-medium leading-none transition-colors duration-300",
                      f.key === placing || f.key === open ? "bg-primary/60 shadow-[inset_0_0_0_2px_var(--foreground)]" : "bg-primary/25 shadow-[inset_0_0_0_1px_var(--brand-green-ink)]",
                    )}
                    style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%` }}
                  >
                    {f.label || f.key}
                  </span>
                ))}
            </PdfSurface>
            {pages > 1 ? (
              <div className="mt-3 flex justify-center">
                <Pager page={page} total={pages} onGo={(n) => setPage(Math.min(Math.max(n, 1), pages))} />
              </div>
            ) : null}
          </>
        ) : (
          <p className="grid min-h-80 place-items-center rounded-[20px] bg-[#f3f5ef] px-6 text-center text-[15px] text-muted-foreground">Elige un PDF en «Documento» para verlo aquí.</p>
        )}
      </div>
    </div>
  );
}
