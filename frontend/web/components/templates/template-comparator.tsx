"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Check, Columns3, Copy, Minus, MoveRight, Plus, X } from "lucide-react";

import { SlaInput } from "@/components/envelope/sla-input";
import { MultilateralWarningDialog } from "@/components/signature/multilateral-warning-dialog";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  applyEnvelopeTemplate,
  describeSla,
  ENVELOPE_METHOD_OPTIONS,
  OTP_OPTIONS,
  type EnvelopeDraft,
  type EnvelopeTemplate,
} from "@/libs/envelope-template";
import { METHOD_ICONS } from "@/libs/method-icons";
import { EASE_OUT } from "@/libs/motion";
import { useMethodToggle } from "@/libs/use-method-toggle";
import type { OtpChannel, SignatureMethod } from "@/libs/types";
import { cn } from "@/libs/utils";

/** Plantilla nueva en edición: parte de una existente (`base`) o de cero. */
export interface TemplateDraftState {
  name: string;
  base: EnvelopeTemplate | null;
  draft: EnvelopeDraft;
}

export const BLANK_DRAFT: EnvelopeDraft = {
  methods: ["DIGITAL"],
  sequential: true,
  otpChannel: "NONE",
  requireIdScan: false,
  requirePasskey: false,
  slaHours: 72,
};

export function draftFrom(base: EnvelopeTemplate | null): TemplateDraftState {
  return { name: "", base, draft: base ? applyEnvelopeTemplate(base) : { ...BLANK_DRAFT, methods: [...BLANK_DRAFT.methods] } };
}

const methodLabel = (m: SignatureMethod) => ENVELOPE_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m;
const otpLabel = (c: OtpChannel) => OTP_OPTIONS.find((o) => o.value === c)?.label ?? "Sin código";
const dateFmt = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric" });

/** En qué se separa la plantilla nueva de la que copia, dicho en palabras cortas. */
export function describeDiff(base: EnvelopeTemplate, draft: EnvelopeDraft): string[] {
  const from = applyEnvelopeTemplate(base);
  const out: string[] = [];
  const added = draft.methods.filter((m) => !from.methods.includes(m)).map(methodLabel);
  const removed = from.methods.filter((m) => !draft.methods.includes(m)).map(methodLabel);
  if (added.length) out.push(`agrega ${added.join(" y ")}`);
  if (removed.length) out.push(`quita ${removed.join(" y ")}`);
  if (draft.sequential !== from.sequential) out.push(draft.sequential ? "uno tras otro" : "todos a la vez");
  if (draft.otpChannel !== from.otpChannel) out.push(otpLabel(draft.otpChannel).toLowerCase());
  if (draft.requireIdScan !== from.requireIdScan) out.push(draft.requireIdScan ? "pide INE" : "sin INE");
  if (draft.requirePasskey !== from.requirePasskey) out.push(draft.requirePasskey ? "exige passkey" : "sin passkey");
  if (draft.slaHours !== from.slaHours) out.push(`plazo de ${describeSla(draft.slaHours)}`);
  return out;
}

const ROWS = [
  { key: "methods", label: "Cómo firman" },
  { key: "order", label: "Orden" },
  { key: "otp", label: "Código" },
  { key: "ine", label: "INE" },
  { key: "passkey", label: "Passkey" },
  { key: "sla", label: "Plazo" },
] as const;
type RowKey = (typeof ROWS)[number]["key"];

function MethodChip({ method, active = true, onClick }: { method: SignatureMethod; active?: boolean; onClick?: () => void }) {
  const Icon = METHOD_ICONS[method];
  const body = (
    <>
      {onClick && active ? <Check className="size-3" strokeWidth={2.5} aria-hidden /> : <Icon className="size-3.5" strokeWidth={1.8} aria-hidden />}
      {methodLabel(method)}
    </>
  );
  const cls = cn(
    "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs transition-[background-color,box-shadow,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
    active ? "bg-foreground font-semibold text-background" : "text-muted-foreground shadow-[inset_0_0_0_1px_rgb(25_25_25/0.14)] hover:-translate-y-px hover:shadow-[0_0_0_2px_var(--color-primary)]",
  );
  if (!onClick) return <span className={cls}>{body}</span>;
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={cn(cls, "outline-none focus-visible:ring-2 focus-visible:ring-ring")}>
      {body}
    </button>
  );
}

function MobileLabel({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground sm:hidden">
      {children}
    </span>
  );
}

function Yes() {
  return (
    <span className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
      <Check className="size-3" strokeWidth={2.75} aria-label="Sí" />
    </span>
  );
}
function No() {
  return <Minus className="ml-1 size-4 text-foreground/25" aria-label="No" />;
}

function SlaBar({ hours, max, fresh = false }: { hours: number; max: number; fresh?: boolean }) {
  const reduce = useReducedMotion();
  return (
    <div className="w-full max-w-36">
      <span className="text-[15px] font-semibold tabular-nums">{describeSla(hours)}</span>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-foreground/[0.07]">
        <motion.span
          className={cn("block h-full origin-left rounded-full", fresh ? "bg-primary" : "bg-foreground")}
          initial={reduce ? false : { scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: 1, ease: EASE_OUT, delay: 0.3 }}
          style={{ width: `${Math.max(4, Math.min(100, (hours / max) * 100))}%` }}
        />
      </div>
    </div>
  );
}

function readCell(t: EnvelopeTemplate, row: RowKey, maxSla: number): ReactNode {
  switch (row) {
    case "methods":
      return (
        <div className="flex flex-wrap gap-1.5">
          {t.allowedMethods.map((m) => (
            <MethodChip key={m} method={m} />
          ))}
        </div>
      );
    case "order":
      return (
        <span className="inline-flex items-center gap-2 text-sm">
          {t.order === "SECUENCIAL" ? <MoveRight className="size-4" aria-hidden /> : <Columns3 className="size-4" aria-hidden />}
          {t.order === "SECUENCIAL" ? "Uno tras otro" : "Todos a la vez"}
        </span>
      );
    case "otp":
      return <span className={cn("text-sm", t.otpChannel === "NONE" && "text-muted-foreground")}>{otpLabel(t.otpChannel)}</span>;
    case "ine":
      return t.requireIdScan ? <Yes /> : <No />;
    case "passkey":
      return t.requirePasskey ? <Yes /> : <No />;
    case "sla":
      return <SlaBar hours={t.slaHours} max={maxSla} />;
  }
}

/**
 * Plantillas lado a lado, una columna cada una. La nueva se arma en la última columna (verde), partiendo de una
 * existente con «Duplicar» o de cero; el nombre es único y no se edita después, así que cambiar es duplicar.
 */
export function TemplateComparator({
  templates,
  editing,
  onEdit,
  onDuplicate,
}: {
  templates: EnvelopeTemplate[];
  editing: TemplateDraftState | null;
  onEdit: (next: TemplateDraftState) => void;
  onDuplicate: (t: EnvelopeTemplate) => void;
}) {
  const reduce = useReducedMotion();
  const [hover, setHover] = useState<number | null>(null);
  const [moreMethods, setMoreMethods] = useState(false);
  const maxSla = useMemo(() => Math.max(168, ...templates.map((t) => t.slaHours), editing?.draft.slaHours ?? 0), [templates, editing]);
  const setDraft = (patch: Partial<EnvelopeDraft>) => editing && onEdit({ ...editing, draft: { ...editing.draft, ...patch } });
  const { toggle, warning } = useMethodToggle(editing?.draft.methods ?? [], (methods) => setDraft({ methods }));

  const cols = templates.length;
  // En celular no hay columna de etiquetas: cada celda lleva la suya arriba y se desliza de plantilla en plantilla.
  // repeat(0, …) no es válido en CSS: sin plantillas, la tabla es solo etiquetas y la columna nueva.
  const gridCols = cols === 0
    ? "grid-cols-[minmax(15.5rem,24rem)] sm:w-fit sm:grid-cols-[10rem_minmax(15.5rem,24rem)]"
    : editing
    ? "grid-cols-[repeat(var(--cols),minmax(13.5rem,1fr))_minmax(15.5rem,1.15fr)] sm:grid-cols-[10rem_repeat(var(--cols),minmax(13.5rem,1fr))_minmax(15.5rem,1.15fr)]"
    : "grid-cols-[repeat(var(--cols),minmax(13.5rem,1fr))] sm:grid-cols-[10rem_repeat(var(--cols),minmax(13.5rem,1fr))]";
  const cellBase = "flex flex-col items-start justify-center gap-2 border-t sm:flex-row sm:items-center sm:justify-start sm:gap-0 border-foreground/[0.07] px-4 py-4 transition-colors duration-300";
  const colCls = (i: number) => (hover === i ? "bg-background" : "");
  const draftCell = "border-t-primary/25 bg-[#f4f8ea] shadow-[inset_2px_0_0_var(--color-primary)]";

  function draftCellBody(row: RowKey): ReactNode {
    if (!editing) return null;
    const d = editing.draft;
    switch (row) {
      case "methods":
        return (
          <div role="group" aria-label="Tipos de firma de la nueva plantilla" className="flex flex-wrap gap-1.5">
            {ENVELOPE_METHOD_OPTIONS.filter(({ value }) => moreMethods || d.methods.includes(value)).map(({ value }) => (
              <MethodChip key={value} method={value} active={d.methods.includes(value)} onClick={() => toggle(value)} />
            ))}
            <button
              type="button"
              aria-expanded={moreMethods}
              onClick={() => setMoreMethods((v) => !v)}
              className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border-[1.5px] border-dashed border-foreground/30 px-2.5 text-xs text-muted-foreground outline-none hover:border-foreground/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {moreMethods ? "Listo" : (
                <>
                  <Plus className="size-3" strokeWidth={2.25} aria-hidden /> Agregar
                </>
              )}
            </button>
          </div>
        );
      case "order":
        return (
          <div role="radiogroup" aria-label="Orden de la nueva plantilla" className="inline-flex gap-0.5 rounded-full bg-foreground/[0.06] p-[3px]">
            {[true, false].map((seq) => (
              <button
                key={String(seq)}
                type="button"
                role="radio"
                aria-checked={d.sequential === seq}
                onClick={() => setDraft({ sequential: seq })}
                className="relative h-8 whitespace-nowrap rounded-full px-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {d.sequential === seq ? (
                  <motion.span layoutId="tpl-draft-order" transition={{ duration: 0.4, ease: EASE_OUT }} className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.1)]" />
                ) : null}
                <span className={cn("relative", d.sequential === seq ? "font-semibold" : "text-muted-foreground")}>{seq ? "Uno tras otro" : "A la vez"}</span>
              </button>
            ))}
          </div>
        );
      case "otp":
        return (
          <div className="w-full max-w-52">
            <Select aria-label="Código de la nueva plantilla" value={d.otpChannel} onChange={(e) => setDraft({ otpChannel: e.target.value as OtpChannel })}>
              {OTP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
        );
      case "ine":
        return <Switch aria-label="Pedir INE en la nueva plantilla" checked={d.requireIdScan} onCheckedChange={(v) => setDraft({ requireIdScan: v })} />;
      case "passkey":
        return <Switch aria-label="Exigir passkey en la nueva plantilla" checked={d.requirePasskey} onCheckedChange={(v) => setDraft({ requirePasskey: v })} />;
      case "sla":
        return (
          <div className="space-y-2 [&_.w-28]:w-20 [&_.w-32]:w-28">
            <SlaInput id="tpl-draft-sla" hours={d.slaHours} onChange={(slaHours) => setDraft({ slaHours })} />
            <SlaBar hours={d.slaHours} max={maxSla} fresh />
          </div>
        );
    }
  }

  return (
    <>
      <div id="tpl-comparador" className="relative snap-x overflow-x-auto pb-2 [scrollbar-width:thin] sm:snap-none">
        <div role="table" aria-label="Comparación de plantillas" className={cn("relative grid min-w-max overflow-clip rounded-[1.75rem] bg-background/55 shadow-[inset_0_0_0_1px_rgb(25_25_25/0.06)] sm:min-w-0", gridCols)} style={{ "--cols": cols } as React.CSSProperties} onMouseLeave={() => setHover(null)}>
          {/* Encabezados */}
          <div role="row" className="contents">
            <div role="columnheader" className="hidden px-4 py-5 sm:block">
              <span className="sr-only">Característica</span>
            </div>
            {templates.map((t, i) => (
              <motion.div
                role="columnheader"
                key={t.id}
                onMouseEnter={() => setHover(i)}
                initial={reduce ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.05 * i }}
                className={cn("min-w-0 px-4 pb-4 pt-5 transition-colors duration-300", colCls(i))}
              >
                <span className="block text-xs text-muted-foreground">Creada el {dateFmt.format(new Date(t.createdAt))}</span>
                <h3 className="mt-1 line-clamp-2 text-lg font-medium tracking-[-0.02em]" title={t.name}>
                  {t.name}
                </h3>
                <div className="mt-3 flex items-center gap-1.5">
                  <Link
                    href={`/new?plantilla=${encodeURIComponent(t.id)}` as never}
                    aria-label={`Usar la plantilla ${t.name}`}
                    className="group/cta inline-flex h-9 items-center gap-2 rounded-full bg-foreground pl-4 pr-1 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]"
                  >
                    Usar
                    <span className="grid size-7 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 group-hover/cta:translate-x-0.5">
                      <ArrowRight className="size-3.5" strokeWidth={2.25} aria-hidden />
                    </span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => onDuplicate(t)}
                    aria-label={`Duplicar la plantilla ${t.name}`}
                    title="Duplicar y ajustar"
                    className="grid size-9 place-items-center rounded-full shadow-[inset_0_0_0_1px_rgb(25_25_25/0.14)] outline-none transition-[background-color,box-shadow] duration-300 hover:bg-background hover:shadow-[0_0_0_1px_rgb(25_25_25/0.14)] focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Copy className="size-3.5" aria-hidden />
                  </button>
                </div>
              </motion.div>
            ))}
            {editing ? (
              <motion.div
                role="columnheader"
                initial={reduce ? false : { opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.6, ease: EASE_OUT }}
                className="bg-[#f4f8ea] px-4 pb-4 pt-5 shadow-[inset_2px_0_0_var(--color-primary)]"
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-green-ink">
                  <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden />
                  Nueva, sin guardar
                </span>
                <input
                  autoFocus
                  aria-label="Nombre de la nueva plantilla"
                  placeholder="Nombre de la plantilla"
                  value={editing.name}
                  maxLength={120}
                  onChange={(e) => onEdit({ ...editing, name: e.target.value })}
                  className="mt-1.5 h-10 w-full rounded-xl bg-background px-3 text-[17px] font-medium shadow-[0_0_0_2px_var(--color-primary)] outline-none placeholder:font-normal placeholder:text-muted-foreground"
                />
                <span className="mt-1.5 block truncate text-xs text-muted-foreground">{editing.base ? `Copia de «${editing.base.name}»` : "Desde cero"}</span>
              </motion.div>
            ) : null}
          </div>

          {ROWS.map((row) => (
            <div role="row" key={row.key} className="contents">
              <div role="rowheader" className={cn(cellBase, "hidden text-[13px] font-medium text-muted-foreground sm:flex")}>
                {row.label}
              </div>
              {templates.map((t, i) => (
                <div role="cell" key={t.id} onMouseEnter={() => setHover(i)} className={cn(cellBase, "min-w-0 snap-start", colCls(i))}>
                  <MobileLabel>{row.label}</MobileLabel>
                  {readCell(t, row.key, maxSla)}
                </div>
              ))}
              {editing ? (
                <div role="cell" className={cn(cellBase, draftCell, "snap-start py-3.5")}>
                  <MobileLabel>{row.label}</MobileLabel>
                  {draftCellBody(row.key)}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      <MultilateralWarningDialog {...warning} />
    </>
  );
}

/** Barra flotante de la plantilla en edición: dice en qué difiere de la original y guarda o descarta. */
export function DraftBar({ editing, saving, onSave, onDiscard }: { editing: TemplateDraftState | null; saving: boolean; onSave: () => void; onDiscard: () => void }) {
  const reduce = useReducedMotion();
  const diff = editing?.base ? describeDiff(editing.base, editing.draft) : [];
  const name = editing?.name.trim() || "La nueva plantilla";
  const summary = !editing
    ? ""
    : editing.base
      ? diff.length
        ? `difiere de «${editing.base.name}» en ${diff.length === 1 ? "una cosa" : `${diff.length} cosas`}: ${diff.join(", ")}.`
        : `es igual a «${editing.base.name}». Cambia algo o guárdala con otro nombre.`
      : `pide ${editing.draft.methods.map(methodLabel).join(", ") || "ningún tipo de firma"} · ${describeSla(editing.draft.slaHours)}.`;
  return (
    <AnimatePresence>
      {editing ? (
        <motion.div
          initial={reduce ? false : { opacity: 0, y: 32, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 24 }}
          transition={{ duration: 0.5, ease: EASE_OUT }}
          className="fixed bottom-24 left-3 right-[calc(0.75rem+var(--companion,0px))] z-40 sm:bottom-4 mx-auto flex max-w-3xl flex-wrap items-center gap-3 rounded-[1.75rem] bg-foreground py-2.5 pl-5 pr-2.5 text-background shadow-[0_30px_60px_-30px_rgb(25_25_25/0.8)] sm:flex-nowrap sm:rounded-full"
          role="region"
          aria-label="Plantilla en edición"
        >
          <p className="min-w-0 basis-full text-sm sm:basis-auto sm:flex-1" aria-live="polite">
            <b className="font-semibold">{name}</b> <span className="text-background/60">{summary}</span>
          </p>
          <div className="ml-auto flex items-center gap-1">
            <button type="button" onClick={onDiscard} className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm text-background/70 outline-none hover:text-background focus-visible:ring-2 focus-visible:ring-primary">
              <X className="size-4" aria-hidden /> Descartar
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={saving}
              className="group/save inline-flex h-11 items-center gap-2.5 rounded-full bg-primary pl-5 pr-1.5 text-sm font-semibold text-primary-foreground outline-none transition-transform duration-300 focus-visible:ring-2 focus-visible:ring-background active:scale-[0.98] disabled:opacity-70"
            >
              {saving ? "Guardando…" : "Guardar"}
              <span className="grid size-8 place-items-center rounded-full bg-foreground text-primary transition-transform duration-300 group-hover/save:scale-105">
                <Check className="size-3.5" strokeWidth={2.5} aria-hidden />
              </span>
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

