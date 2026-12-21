/**
 * «Tabla de caminos»: un proceso largo se lee como pasos × casos. El caso es una lista de opciones del formato (p. ej.
 * «Tipo de gasto») y cada paso dice para qué opciones aplica. No cambia el modelo del BFF: «aplica para A y B» se guarda
 * como las mismas condiciones Y de siempre (`!= C`, `!= D`… o `== A` cuando es una sola).
 */
import { allVariables, type Condition, type Flow, type FlowStep } from "@/libs/flow";

/** Más columnas no caben junto al panel del paso; con más opciones se sigue editando como condición normal. */
export const MAX_PATH_OPTIONS = 6;

export interface PathDimension {
  key: string;
  label: string;
  options: string[];
}

const isChoice = (c: Condition) => c.op === "==" || c.op === "!=";

/**
 * La lista de opciones que más usan las condiciones de los pasos. Si ninguna se usa todavía, la primera lista corta,
 * para que se pueda empezar a separar caminos con un toque. Sin listas aptas, `null`.
 */
export function pathDimension(flow: Pick<Flow, "variables" | "derived" | "steps">): PathDimension | null {
  const candidates = allVariables(flow).filter(
    (v) => v.type === "select" && (v.options?.length ?? 0) >= 2 && (v.options?.length ?? 0) <= MAX_PATH_OPTIONS,
  );
  if (!candidates.length) return null;
  const uses = (key: string) =>
    flow.steps.filter((s) => (s.when ?? []).some((c) => c.variable === key && isChoice(c))).length;
  const best = candidates.reduce((a, b) => (uses(b.key) > uses(a.key) ? b : a));
  return { key: best.key, label: best.label || best.key, options: [...(best.options ?? [])] };
}

/** Opciones del caso para las que el paso aplica (solo miran las condiciones `==`/`!=` sobre esa lista). */
export function appliesTo(step: FlowStep, dim: PathDimension): string[] {
  const own = (step.when ?? []).filter((c) => c.variable === dim.key && isChoice(c));
  return dim.options.filter((o) => own.every((c) => (c.op === "==" ? String(c.value) === o : String(c.value) !== o)));
}

/** Condiciones que no son del caso (p. ej. «Monto supera 50000»): se muestran y editan aparte. */
export function otherConditions(step: FlowStep, dim: PathDimension | null): Condition[] {
  return (step.when ?? []).filter((c) => !dim || c.variable !== dim.key || !isChoice(c));
}

/**
 * Reescribe las condiciones del caso para que el paso aplique exactamente a `chosen`. Todas → sin condición; una → `==`;
 * varias → `!=` de las que no van. Las demás condiciones se conservan. Sin ninguna opción no se cambia nada: un paso que
 * no aplica a nadie se elimina, no se esconde.
 */
export function withAppliesTo(step: FlowStep, dim: PathDimension, chosen: readonly string[]): FlowStep {
  const keep = dim.options.filter((o) => chosen.includes(o));
  if (!keep.length) return step;
  const own: Condition[] =
    keep.length === dim.options.length
      ? []
      : keep.length === 1
        ? [{ variable: dim.key, op: "==", value: keep[0]! }]
        : dim.options.filter((o) => !keep.includes(o)).map((o) => ({ variable: dim.key, op: "!=" as const, value: o }));
  return withWhen(step, [...own, ...otherConditions(step, dim)]);
}

/** «Bienes y servicios y Entrust», «Bienes, Entrust y Viaje». */
export function listJoin(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

/** Cómo se separa la lista en la tabla: antes de este paso empieza (o termina) un tramo que no es para todos. */
export function pathBreaks(flow: Pick<Flow, "steps">, dim: PathDimension | null): Map<string, "split" | "join"> {
  const out = new Map<string, "split" | "join">();
  if (!dim) return out;
  let prevAll: boolean | null = null;
  for (const s of flow.steps) {
    const all = appliesTo(s, dim).length === dim.options.length;
    if (prevAll !== null && all !== prevAll) out.set(s.id, all ? "join" : "split");
    prevAll = all;
  }
  return out;
}

const GENERIC = new Set(["gasto", "gastos", "costo", "costos", "de", "del", "la", "el", "los", "las", "y"]);

/** Encabezado corto de columna: lo que va entre paréntesis, o la primera palabra con significado («Oficina», «Bienes»). */
export function shortOption(option: string): string {
  const paren = option.match(/\(([^)]+)\)/)?.[1]?.trim();
  if (paren) return paren;
  const head = option.split(",")[0]!.trim();
  if (head.length <= 12) return head;
  const word = head.split(/\s+/).find((w) => !GENERIC.has(w.toLowerCase())) ?? head;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** El paso con estas condiciones; sin ninguna, sin la clave `when` (el paso siempre aplica). */
export function withWhen(step: FlowStep, when: Condition[]): FlowStep {
  const next: FlowStep = { ...step, when };
  if (!when.length) delete next.when;
  return next;
}
