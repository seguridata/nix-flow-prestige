import type { CellValue, LookupColumn, LookupCondition, LookupQuery } from "@/libs/lookup";

/**
 * Prueba rápida de la hoja viva: un campo por dato (Área, Monto…) y la consulta se arma sola. Las columnas de
 * rango («Monto desde» y «Monto hasta») comparten un solo campo. En las condiciones el valor de prueba va a la
 * izquierda: `gte` sobre «desde» quiere decir «el monto es mayor o igual que lo que dice la fila».
 */
export interface QuickField {
  id: string;
  label: string;
  type: LookupColumn["type"];
  options?: string[];
  conditions: { column: string; op: LookupCondition["op"] }[];
}

const FROM = /\b(desde|m[ií]nimo|m[ií]n|inicio|de)$/i;
const TO = /\b(hasta|m[ií]ximo|m[ií]x|l[ií]mite|fin|a)$/i;

function rangeBase(label: string): { base: string; side: "from" | "to" } | null {
  const clean = label.trim();
  const from = clean.match(FROM);
  if (from) return { base: clean.slice(0, from.index).trim(), side: "from" };
  const to = clean.match(TO);
  if (to) return { base: clean.slice(0, to.index).trim(), side: "to" };
  return null;
}

/** Hasta `max` campos: los primeros datos por los que se puede consultar la tabla. */
export function quickFields(columns: readonly LookupColumn[], max = 3): QuickField[] {
  const out: QuickField[] = [];
  const ranges = new Map<string, QuickField>();
  for (const c of columns) {
    if (out.length >= max && !ranges.has(rangeBase(c.label)?.base.toLocaleLowerCase("es-MX") ?? "\0")) continue;
    if (c.type === "number" || c.type === "date") {
      const r = rangeBase(c.label);
      if (r && r.base) {
        const k = r.base.toLocaleLowerCase("es-MX");
        const cond = { column: c.key, op: r.side === "from" ? ("gte" as const) : ("lte" as const) };
        const existing = ranges.get(k);
        if (existing) {
          existing.conditions.push(cond);
          continue;
        }
        if (out.length >= max) continue;
        const field: QuickField = { id: `range:${k}`, label: r.base, type: c.type, conditions: [cond] };
        ranges.set(k, field);
        out.push(field);
        continue;
      }
    }
    if (out.length >= max) continue;
    out.push({ id: c.key, label: c.label, type: c.type, options: c.options, conditions: [{ column: c.key, op: "eq" }] });
  }
  return out;
}

/** La consulta con los campos que tienen valor; `null` si no se escribió nada. */
export function buildQuickQuery(tableKey: string, fields: readonly QuickField[], values: Record<string, string>): LookupQuery | null {
  const match: LookupCondition[] = [];
  for (const f of fields) {
    const raw = (values[f.id] ?? "").trim();
    if (!raw) continue;
    let value: CellValue = raw;
    if (f.type === "number") {
      const n = Number(raw.replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n)) continue;
      value = n;
    }
    for (const c of f.conditions) match.push({ column: c.column, op: c.op, source: { value }, emptyMatchesAny: true });
  }
  return match.length ? { table: tableKey, match } : null;
}

/** Columna que dice el resultado (quién responde): la primera que suena a persona, si no la última de texto. */
export function answerColumn(columns: readonly LookupColumn[], used: readonly string[]): LookupColumn | undefined {
  const free = columns.filter((c) => !used.includes(c.key));
  return free.find((c) => /respon|nombre|persona|firma|aprueba|quien|quién/i.test(c.label)) ?? [...free].reverse().find((c) => c.type === "text") ?? free[0];
}
