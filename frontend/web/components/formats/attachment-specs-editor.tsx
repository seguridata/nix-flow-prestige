"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";

import { chip, EditRow, pillButton, RowChevron } from "@/components/formats/edit-row";
import { addClass, ControlInput, FichaRow, Segmented } from "@/components/new/ficha";
import {
  ACCEPT_LABEL,
  acceptText,
  effectiveMin,
  emptySpec,
  MAX_FILES_PER_SPEC,
  MAX_SIZE_MB,
  MAX_SPECS,
  type AttachmentAccept,
  type AttachmentSpec,
} from "@/libs/attachments";
import { columnKeyFrom } from "@/libs/lookup";
import { cn } from "@/libs/utils";

const ACCEPTS = Object.keys(ACCEPT_LABEL) as AttachmentAccept[];
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));

/** «Anexos del formato»: qué archivos debe adjuntar quien lo llena (cotizaciones, comprobantes…). Un renglón por anexo. */
export function AttachmentSpecsEditor({ value, onChange }: { value: AttachmentSpec[]; onChange: (v: AttachmentSpec[]) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const set = (i: number, patch: Partial<AttachmentSpec>) => onChange(value.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <>
      {value.length > 0 ? (
        <ul className="border-t border-foreground">
          {value.map((s, i) => {
            const on = open === i;
            const id = `anexo-${i}`;
            return (
              <EditRow
                key={i}
                open={on}
                editor={
                  <>
                    <FichaRow label="Nombre" hint="En plural si pides varios" htmlFor={`${id}-n`}>
                      <ControlInput
                        id={`${id}-n`}
                        maxLength={80}
                        placeholder="Ej. Cotizaciones"
                        value={s.label}
                        aria-invalid={!s.label.trim()}
                        onChange={(e) => set(i, { label: e.target.value })}
                        onBlur={() => {
                          // La clave nace del nombre la primera vez; después ya no se mueve (los datos enviados la usan).
                          if (/^anexo_\d+$/.test(s.key) && s.label.trim()) {
                            set(i, { key: columnKeyFrom(s.label, value.filter((_, j) => j !== i).map((x) => x.key)) });
                          }
                        }}
                      />
                    </FichaRow>
                    <FichaRow label="Ayuda" hint="Opcional" htmlFor={`${id}-a`}>
                      <ControlInput id={`${id}-a`} maxLength={200} placeholder="Ej. De proveedores distintos" value={s.help ?? ""} onChange={(e) => set(i, { help: e.target.value || undefined })} />
                    </FichaRow>
                    <FichaRow label="¿Es obligatorio?">
                      <Segmented
                        label={`¿El anexo ${i + 1} es obligatorio?`}
                        value={s.required ? "si" : "no"}
                        options={[
                          { value: "si", label: "Sí" },
                          { value: "no", label: "No" },
                        ]}
                        onChange={(r) => set(i, { required: r === "si", min: r === "si" ? Math.max(1, s.min) : s.min })}
                      />
                    </FichaRow>
                    <FichaRow label="Cuántos archivos">
                      <div className="grid grid-cols-2 gap-2.5">
                        <NumberField label="Mínimo" min={s.required ? 1 : 0} max={MAX_FILES_PER_SPEC} value={s.min} onChange={(v) => set(i, { min: clamp(v || 0, 0, MAX_FILES_PER_SPEC) })} />
                        <NumberField label="Máximo" min={1} max={MAX_FILES_PER_SPEC} value={s.max} invalid={s.min > s.max} onChange={(v) => set(i, { max: clamp(v || 1, 1, MAX_FILES_PER_SPEC) })} />
                      </div>
                    </FichaRow>
                    <FichaRow label="Tamaño máximo">
                      <NumberField label="MB por archivo" min={1} max={MAX_SIZE_MB} value={s.maxSizeMB} onChange={(v) => set(i, { maxSizeMB: clamp(v || 1, 1, MAX_SIZE_MB) })} />
                    </FichaRow>
                    <FichaRow label="Tipos aceptados">
                      <div className="flex flex-wrap gap-2">
                        {ACCEPTS.map((a) => {
                          const picked = s.accept.includes(a);
                          return (
                            <button
                              key={a}
                              type="button"
                              aria-pressed={picked}
                              className={chip(picked)}
                              onClick={() => {
                                // «Cualquier archivo» es excluyente con los demás tipos.
                                const next = a === "any" ? (picked ? [] : ["any" as const]) : picked ? s.accept.filter((x) => x !== a) : [...s.accept.filter((x) => x !== "any"), a];
                                set(i, { accept: next });
                              }}
                            >
                              {ACCEPT_LABEL[a]}
                            </button>
                          );
                        })}
                      </div>
                    </FichaRow>
                    <FichaRow label="Clave" hint="Para conectar con otros sistemas" htmlFor={`${id}-k`}>
                      <ControlInput id={`${id}-k`} className="font-mono" value={s.key} onChange={(e) => set(i, { key: e.target.value })} />
                    </FichaRow>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        className={pillButton}
                        onClick={() => {
                          onChange(value.filter((_, j) => j !== i));
                          setOpen(null);
                        }}
                      >
                        <Trash2 className="size-4" strokeWidth={1.75} aria-hidden /> Quitar anexo
                      </button>
                    </div>
                  </>
                }
              >
                <button
                  type="button"
                  aria-expanded={on}
                  onClick={() => setOpen(on ? null : i)}
                  className="grid min-h-16 w-full grid-cols-[minmax(0,1fr)_44px] items-center gap-x-4 rounded-[14px] py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink"
                >
                  <span className="min-w-0">
                    <span className="block break-words text-base font-medium">{s.label.trim() || <span className="text-destructive">Falta el nombre</span>}</span>
                    <span className="block text-sm text-muted-foreground">
                      {s.required ? "Obligatorio" : "Opcional"}, de {effectiveMin(s)} a {s.max} archivos. {acceptText(s)}
                    </span>
                  </span>
                  <RowChevron open={on} />
                </button>
              </EditRow>
            );
          })}
        </ul>
      ) : null}
      <button
        type="button"
        className={`${addClass} mt-4 disabled:pointer-events-none disabled:opacity-50`}
        disabled={value.length >= MAX_SPECS}
        onClick={() => {
          onChange([...value, emptySpec(value.map((x) => x.key))]);
          setOpen(value.length);
        }}
      >
        <Plus className="size-4" strokeWidth={1.9} aria-hidden /> Agregar anexo
      </button>
      {value.length >= MAX_SPECS ? <p className="mt-2 text-sm text-muted-foreground">Máximo {MAX_SPECS} anexos por formato.</p> : null}
    </>
  );
}

function NumberField({ label, value, min, max, invalid, onChange }: { label: string; value: number; min: number; max: number; invalid?: boolean; onChange: (n: number) => void }) {
  return (
    <label className="relative block">
      <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[15px] text-muted-foreground">{label}</span>
      <ControlInput type="number" className={cn("text-right tabular-nums", label.length > 8 ? "pl-[8.5rem]" : "pl-20")} min={min} max={max} value={value} aria-invalid={invalid} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}
