import { MULTILATERAL_INCOMPATIBLE } from "@/libs/multilateral-methods";
import type { SignatureMethod } from "@/libs/types";

/** Métodos tras los cuales ya no se puede estampar una autógrafa (el BFF aplica lo mismo). */
const LOCKS_PDF: readonly SignatureMethod[] = [...MULTILATERAL_INCOMPATIBLE, "MULTILATERAL"];

/**
 * Regla Y/O de un firmante (ADR-009): pasos que debe cumplir TODOS; en cada paso basta uno de sus métodos.
 * `[["DIGITAL"],["ACCEPT","AUTOGRAFA"]]` = Digital y (Acepto o Autógrafa). `null` = cualquiera de los autorizados.
 */
export type MethodRule = SignatureMethod[][];

export const METHOD_LABELS: Record<SignatureMethod, string> = {
  DIGITAL: "Firma digital",
  AUTOGRAFA: "Autógrafa",
  BIOMETRICA: "Firma biométrica",
  ACCEPT: "Acepto",
  PASSKEY: "Passkey",
  MULTILATERAL: "Firma avanzada",
  SSH: "Llave SSH",
  CERTIFICADO_UNICO: "Certificado de un solo uso",
  VIDEOFIRMA: "Videofirma",
};

/** Texto legible: «Digital y (Acepto o Autógrafa)». */
export function describeRule(rule: MethodRule | null | undefined): string {
  if (!rule?.length) return "Cualquiera de los tipos de firma autorizados";
  return rule
    .map((step) => {
      const names = step.map((m) => METHOD_LABELS[m] ?? m);
      const text = names.join(" o ");
      return step.length > 1 && rule.length > 1 ? `(${text})` : text;
    })
    .join(" y ");
}

/** Texto en secuencia para el remitente: «Primero Firma biométrica, después Firma digital». */
export function describeSequence(rule: MethodRule | null | undefined): string {
  const steps = (rule ?? []).filter((s) => s.length);
  if (!steps.length) return "Sin firmas elegidas";
  const names = steps.map((step) => {
    const text = step.map((m) => METHOD_LABELS[m] ?? m).join(" o ");
    return step.length > 1 ? `${text} (elige)` : text;
  });
  if (names.length === 1) return names[0]!;
  return names.map((n, i) => (i === 0 ? `Primero ${n}` : i === names.length - 1 ? `al final ${n}` : `después ${n}`)).join(", ");
}

/** Quita pasos vacíos y métodos que ya no están autorizados. Devuelve null si no queda nada. */
export function cleanRule(rule: MethodRule | null | undefined, authorized: readonly SignatureMethod[]): MethodRule | null {
  if (!rule) return null;
  const clean = rule.map((step) => step.filter((m) => authorized.includes(m))).filter((step) => step.length > 0);
  return clean.length ? clean : null;
}

/**
 * Error de una regla antes de mandarla (el BFF valida lo mismo): un método no se repite entre pasos; la firma
 * avanzada (MULTILATERAL) no va con métodos PAdES.
 */
export function ruleProblem(rule: MethodRule | null): string | null {
  if (!rule) return null;
  const all = rule.flat();
  if (new Set(all).size !== all.length) return "Un tipo de firma no puede repetirse en dos firmas.";
  if (all.includes("MULTILATERAL") && all.some((m) => MULTILATERAL_INCOMPATIBLE.includes(m))) {
    return "La firma avanzada no se combina con la firma digital ni con el certificado de un solo uso.";
  }
  return null;
}

/**
 * En orden secuencial: ¿alguien debe firmar con autógrafa después de alguien que debe firmar digital o con firma
 * avanzada? (tras ellas ya no se puede estampar)
 */
export function sequentialConflict(rules: (MethodRule | null)[]): number | null {
  let lockedBefore = false;
  for (const [index, rule] of rules.entries()) {
    if (!rule) continue;
    if (lockedBefore && rule.some((step) => step.every((m) => m === "AUTOGRAFA"))) return index;
    if (rule.some((step) => step.length > 0 && step.every((m) => LOCKS_PDF.includes(m)))) lockedBefore = true;
  }
  return null;
}

/** Pasos que faltan según la respuesta de firmar (el BFF manda `pendingSteps`; vacío o ausente = terminó). */
export function remainingAfterSign(result: unknown): MethodRule {
  const steps = (result as { pendingSteps?: unknown } | null)?.pendingSteps;
  return Array.isArray(steps) ? (steps as MethodRule) : [];
}

/** ¿La regla pide este tipo de firma en alguna de sus firmas? (celda de la tabla del envío) */
export function ruleHas(rule: MethodRule | null | undefined, method: SignatureMethod): boolean {
  return (rule ?? []).some((step) => step.includes(method));
}

/**
 * Marca o desmarca un tipo de firma desde la tabla del envío. Al marcarlo se agrega como una firma nueva al
 * final; al desmarcarlo se quita de donde esté y se descartan las firmas que queden vacías.
 */
export function toggleRuleMethod(rule: MethodRule | null | undefined, method: SignatureMethod): MethodRule {
  const steps = (rule ?? []).filter((s) => s.length > 0);
  if (ruleHas(steps, method)) return steps.map((step) => step.filter((m) => m !== method)).filter((step) => step.length > 0);
  return [...steps, [method]];
}
