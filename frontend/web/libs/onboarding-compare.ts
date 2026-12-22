import { hasEngine, type OnboardingCaseView } from "@/libs/onboarding-flow";

/** Lo que el OCR leyó de la INE. Cualquier campo puede faltar: es una ayuda, no un veredicto. */
export interface IneOcr {
  fields?: { curp?: string; nombre?: string; vigencia?: string; mrz?: string[] };
}

export type CompareState = "match" | "differs" | "unread" | "missing";

export interface CompareRow {
  label: string;
  declared: string | null;
  read: string | null;
  state: CompareState;
  /** Resultado en palabras; nunca solo color. */
  verdict: string;
}

const words = (t: string) =>
  t
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean);

/** Nombre de la última línea del MRZ (`PATERNO<MATERNO<<NOMBRES`), que el OCR suele leer mejor que el frente. */
function mrzName(mrz?: string[]): string | null {
  const line = mrz?.find((l) => /^[A-Z]+<[A-Z<]*<<[A-Z]/.test(l) && !/\d/.test(l));
  return line ? words(line).join(" ") : null;
}

function compareName(declared: string, read: string | null): Pick<CompareRow, "state" | "verdict"> {
  if (!read) return { state: "unread", verdict: "Compáralo en la imagen" };
  // El orden cambia (la INE empieza por los apellidos): se comparan las palabras, no la frase.
  const [a, b] = [words(declared).sort().join(" "), words(read).sort().join(" ")];
  return a === b ? { state: "match", verdict: "Coincide" } : { state: "differs", verdict: "No coincide" };
}

/** Lo declarado frente a lo que se leyó de la INE. Lo que no se pudo leer se dice; no se da por bueno. */
export function compareWithIne(row: OnboardingCaseView, ocr: IneOcr | null | undefined, today = new Date()): CompareRow[] {
  const f = ocr?.fields ?? {};
  const name = mrzName(f.mrz) ?? f.nombre ?? null;
  const curp = f.curp?.toUpperCase() ?? null;
  const declaredCurp = row.curp?.toUpperCase() || null;
  const year = f.vigencia ? Number(f.vigencia) : null;
  return [
    { label: "Nombre", declared: row.fullName, read: name, ...compareName(row.fullName, name) },
    {
      label: "CURP",
      declared: declaredCurp,
      read: curp,
      ...(!curp
        ? { state: "unread" as const, verdict: "Compárala en la imagen" }
        : !declaredCurp
          ? { state: "missing" as const, verdict: "No se declaró" }
          : curp === declaredCurp
            ? { state: "match" as const, verdict: "Coincide" }
            : { state: "differs" as const, verdict: "No coincide" }),
    },
    {
      label: "Vigencia",
      declared: null,
      read: year ? `Hasta ${year}` : null,
      ...(!year
        ? { state: "unread" as const, verdict: "Revísala en la imagen" }
        : year >= today.getFullYear()
          ? { state: "match" as const, verdict: "Vigente" }
          : { state: "differs" as const, verdict: "Vencida" }),
    },
  ];
}

/** Lo que dice el motor entre los dos rostros. Sin motor no hay número: compara la persona. */
export function faceVerdict(row: OnboardingCaseView): { score: number | null; ok: boolean; text: string } {
  const score = hasEngine(row) && typeof row.faceMatchScore === "number" ? Math.round(row.faceMatchScore * 100) : null;
  if (!hasEngine(row)) return { score: null, ok: true, text: "No hay motor biométrico: compara tú los dos rostros." };
  if (row.faceMatchOk && row.livenessOk) return { score, ok: true, text: "El motor ve a la misma persona y una captura en vivo." };
  if (row.faceMatchOk) return { score, ok: false, text: "Los rostros se parecen, pero el motor no confirmó que la captura sea en vivo." };
  return { score, ok: false, text: row.livenessOk ? "El motor no confirmó que sea la misma persona." : "El motor no confirmó el rostro ni que la captura sea en vivo." };
}

/** La fila de la mesa: primero lo que esta persona sí puede decidir, y dentro de eso quien más ha esperado. */
export function reviewQueue(rows: OnboardingCaseView[] = [], waiting: (row: OnboardingCaseView) => boolean): OnboardingCaseView[] {
  const since = (r: OnboardingCaseView) => r.submittedAt ?? r.updatedAt ?? r.createdAt;
  return rows.filter(waiting).sort((a, b) => Number(Boolean(a.reviewBlock)) - Number(Boolean(b.reviewBlock)) || since(a).localeCompare(since(b)));
}

/** «hoy, 9:12», «ayer» o «el 19 dic»: desde cuándo espera. */
export function waitingSince(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days <= 0) return `Espera desde hoy, ${at.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" })}`;
  if (days === 1) return "Espera desde ayer";
  return `Espera desde el ${at.toLocaleDateString("es-MX", { day: "numeric", month: "short" })}`;
}
