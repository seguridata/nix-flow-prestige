"use client";

import { useState } from "react";

import { control, ControlInput, ControlSelect, FichaRow, Segmented } from "@/components/new/ficha";
import type { FlowVariable } from "@/libs/flow";
import { cn } from "@/libs/utils";

const plain = (v: FlowVariable) => `${v.label} ${v.key}`.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Texto largo por naturaleza: el contrato solo distingue texto, número, fecha y lista, así que se infiere de la etiqueta. */
const LONG_TEXT = /descrip|justific|motivo|observ|comentari|necesidad|detalle|notas?\b|objetivo|alcance|antecedent|razon/;
const isLongText = (v: FlowVariable) => v.type === "text" && LONG_TEXT.test(plain(v));
const isMoney = (v: FlowVariable) => v.type === "number" && /\bmonto|\bimporte|\bprecio|\bcosto|\bmxn\b/.test(plain(v));

/** Con más opciones que esto, la lista se vuelve buscable en vez de un select enorme. */
const SEARCHABLE_FROM = 12;
/** Una lista opcional, corta y con nombres cortos se muestra completa, sin abrir nada. */
const isShortChoice = (v: FlowVariable, options: string[]) => !v.required && !v.dependsOn && options.length > 0 && options.length <= 3 && options.every((o) => o.length <= 14);

const pesos = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

/** Un dato del formato como renglón de la ficha: etiqueta a la izquierda y el control que le toca a la derecha. */
export function VariableRow({
  variable: v,
  options,
  parentLabel,
  value,
  onChange,
}: {
  variable: FlowVariable;
  /** Opciones vigentes: todas, o solo las del valor elegido en la lista de la que depende. */
  options: string[];
  parentLabel?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = `f-${v.key}`;
  const label = v.label || v.key;
  const waiting = v.type === "select" && !!parentLabel && options.length === 0;
  const long = isLongText(v);
  const money = isMoney(v);
  const choice = v.type === "select" && isShortChoice(v, options);

  const hint = long ? (
    <span className="tabular-nums">{value.length} de 500 caracteres</span>
  ) : parentLabel ? (
    `Depende de «${parentLabel}»`
  ) : money && value && Number.isFinite(Number(value)) ? (
    <span className="tabular-nums">{pesos.format(Number(value))}</span>
  ) : undefined;

  return (
    <div data-target={`dato:${v.key}`} data-field-key={v.key} className="border-t border-[#e3e6e0]">
      <FichaRow label={label} htmlFor={choice ? undefined : id} hint={hint}>
        {choice ? (
          <Segmented label={label} value={value} options={[{ value: "", label: "Sin definir" }, ...options.map((o) => ({ value: o, label: o }))]} onChange={onChange} />
        ) : v.type === "select" && options.length > SEARCHABLE_FROM ? (
          <SearchableList key={options.join("|")} id={id} value={value} options={options} onChange={onChange} />
        ) : v.type === "select" ? (
          <ControlSelect id={id} value={value} disabled={waiting} onChange={(e) => onChange(e.target.value)}>
            <option value="">{waiting ? `Primero elige «${parentLabel}»` : "Elige una opción"}</option>
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </ControlSelect>
        ) : long ? (
          <textarea id={id} value={value} rows={3} maxLength={500} onChange={(e) => onChange(e.target.value)} className={cn(control, "block h-auto min-h-[108px] resize-y px-4 py-3.5 leading-normal")} />
        ) : (
          <div className="relative">
            {money ? (
              <span aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-lg text-muted-foreground">
                $
              </span>
            ) : null}
            <ControlInput
              id={id}
              type={v.type === "number" ? "number" : v.type === "date" ? "date" : "text"}
              inputMode={v.type === "number" ? "decimal" : undefined}
              step={v.type === "number" ? "any" : undefined}
              value={value}
              maxLength={500}
              onChange={(e) => onChange(e.target.value)}
              className={cn(money && "pl-9 text-lg font-medium tabular-nums sm:text-lg")}
            />
          </div>
        )}
      </FichaRow>
    </div>
  );
}

/** Lista buscable: se escribe para filtrar (datalist nativo, accesible por teclado) y solo vale una opción exacta. */
function SearchableList({ id, value, options, onChange }: { id: string; value: string; options: string[]; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const hint = `${id}-hint`;
  const match = (t: string) => options.find((o) => o.toLowerCase() === t.trim().toLowerCase());
  const invalid = text.trim() !== "" && !match(text);
  return (
    <>
      <ControlInput
        id={id}
        list={`${id}-options`}
        autoComplete="off"
        placeholder="Escribe para buscar…"
        value={text}
        aria-describedby={hint}
        aria-invalid={invalid}
        onChange={(e) => {
          setText(e.target.value);
          onChange(match(e.target.value) ?? "");
        }}
        onBlur={() => {
          const m = match(text);
          if (m) setText(m);
        }}
      />
      <datalist id={`${id}-options`}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
      <p id={hint} className={cn("mt-2 text-[13px]", invalid ? "text-destructive" : "text-muted-foreground")}>
        {invalid ? "Elige una opción de la lista." : `${options.length} opciones; escribe para filtrar.`}
      </p>
    </>
  );
}
