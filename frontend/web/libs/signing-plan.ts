import type { SignatureMethod } from "@/libs/types";

/**
 * Plan de firma del firmante (ADR-009): sus pasos en el orden en que se firman, cuáles ya hizo y cuál toca AHORA.
 * La pantalla solo muestra el paso actual: nunca se mezclan los métodos de dos pasos (p. ej. biométrica y firma
 * digital aparecen una después de la otra, no juntas) y no se muestran los que hoy no se pueden usar.
 */

/** Orden de las opciones dentro de un paso: de lo más simple a lo más técnico. */
export const METHOD_ORDER: SignatureMethod[] = [
  "ACCEPT",
  "AUTOGRAFA",
  "PASSKEY",
  "BIOMETRICA",
  "DIGITAL",
  "CERTIFICADO_UNICO",
  "VIDEOFIRMA",
  "SSH",
  "MULTILATERAL",
];
const byOrder = (a: SignatureMethod, b: SignatureMethod) => METHOD_ORDER.indexOf(a) - METHOD_ORDER.indexOf(b);

/** Un paso solo de autógrafa va primero: después de una firma digital ya no se puede estampar (el BFF lo exige). */
const visualOnly = (step: readonly SignatureMethod[]) => step.length > 0 && step.every((m) => m === "AUTOGRAFA");

export type PlanStepState = "done" | "current" | "upcoming" | "unavailable";

export interface PlanStep {
  /** Métodos del paso que el firmante puede usar (ya filtrados y ordenados). En un paso hecho: el que usó. */
  methods: SignatureMethod[];
  state: PlanStepState;
}

export interface SigningPlan {
  steps: PlanStep[];
  /** Índice del paso actual en `steps`, o `null` si no hay ninguno usable. */
  current: number | null;
  /** Métodos que se ofrecen ahora (los del paso actual). */
  now: SignatureMethod[];
}

export function planSigning(input: {
  /** Regla completa del firmante; si falta, se deduce de los pendientes o de los métodos de la solicitud. */
  rule?: SignatureMethod[][] | null;
  pending?: SignatureMethod[][] | null;
  completed?: SignatureMethod[] | null;
  /** Métodos de la solicitud (regla «cualquiera» cuando no hay otra). */
  requestMethods?: readonly SignatureMethod[];
  /** Lo que el BFF permite hoy (estado del PDF y regla). `undefined` = sin filtro. */
  allowedNow?: readonly SignatureMethod[] | null;
  /** Métodos con proveedor configurado. `undefined` o vacío = sin filtro. */
  configured?: ReadonlySet<SignatureMethod> | null;
  /** Métodos que esta pantalla sabe presentar. */
  supported?: readonly SignatureMethod[];
}): SigningPlan {
  const completed = input.completed ?? [];
  const fallback: SignatureMethod[][] = input.requestMethods?.length ? [[...input.requestMethods]] : [];
  const rule = input.rule?.length ? input.rule : input.pending?.length ? input.pending : fallback;
  const doneSteps = rule.filter((step) => step.some((m) => completed.includes(m)));
  const pending = input.pending ?? rule.filter((step) => !step.some((m) => completed.includes(m)));
  const ordered = [...pending.filter(visualOnly), ...pending.filter((s) => !visualOnly(s))];

  const usable = (m: SignatureMethod) =>
    (!input.allowedNow || input.allowedNow.includes(m)) &&
    (!input.configured || input.configured.size === 0 || input.configured.has(m)) &&
    (!input.supported || input.supported.includes(m));

  const steps: PlanStep[] = doneSteps.map((step) => ({ methods: step.filter((m) => completed.includes(m)), state: "done" }));
  let current: number | null = null;
  for (const step of ordered) {
    const methods = step.filter(usable).sort(byOrder);
    if (!methods.length) {
      steps.push({ methods: [...step].sort(byOrder), state: "unavailable" });
      continue;
    }
    if (current === null) {
      current = steps.length;
      steps.push({ methods, state: "current" });
    } else {
      steps.push({ methods, state: "upcoming" });
    }
  }
  return { steps, current, now: current === null ? [] : steps[current]!.methods };
}
