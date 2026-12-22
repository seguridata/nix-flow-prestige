/**
 * Lógica pura del onboarding de identidad: pasos, quién debe actuar y cómo se lee cada evento de
 * auditoría. Refleja lo que el servidor decide (`enable-policy.ts`), pero nunca lo sustituye: el
 * servidor es quien aplica la regla; aquí solo se anticipa para explicarla.
 */

export type OnboardingStatus =
  | "BORRADOR"
  | "DATOS"
  | "INE"
  | "PRUEBA_VIDA"
  | "EN_REVISION"
  | "CORRECCION"
  | "HABILITADO"
  | "RECHAZADO";

export interface OnboardingCaseView {
  id: string;
  kind: string;
  status: OnboardingStatus | string;
  fullName: string;
  email: string;
  curp?: string | null;
  rfc?: string | null;
  ineVerified: boolean;
  hasIneFront: boolean;
  hasIneBack: boolean;
  hasSelfie: boolean;
  livenessOk: boolean;
  faceMatchOk: boolean;
  faceMatchScore?: number | null;
  biometricEngine?: string | null;
  enabledSignerId?: string | null;
  /** El servidor está en modo de prueba: un admin puede eliminar altas que ya se habilitaron. */
  enabledDeleteAllowed?: boolean;
  /** Usuario de acceso generado en el alta (inicial del nombre + primer apellido). */
  username?: string | null;
  notes?: string | null;
  biometricConsentAt?: string | null;
  biometricConsentVersion?: string | null;
  ineHash?: string | null;
  livenessHash?: string | null;
  createdAt: string;
  updatedAt?: string;
  requestedByName?: string | null;
  /** Mesa de control: desde cuándo espera, qué se pidió corregir y la última decisión de una persona. */
  submittedAt?: string | null;
  correctionItems?: string[];
  reviewReason?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  /** Por qué quien consulta no puede decidir: pidió el alta (REQUESTER) o es la suya (SELF). */
  reviewBlock?: "REQUESTER" | "SELF" | null;
}

export type ReviewMode = "engine" | "manual" | "manual-override";

const CLOSED = new Set(["HABILITADO", "RECHAZADO"]);

export const isClosed = (row: Pick<OnboardingCaseView, "status">) => CLOSED.has(row.status);
export const hasConsent = (row: Pick<OnboardingCaseView, "biometricConsentAt">) => Boolean(row.biometricConsentAt);

/** Lo que la mesa puede pedir que se corrija. Refleja `CORRECTION_ITEMS` del servidor (review-policy.ts). */
export const CORRECTION_ITEMS = [
  { value: "INE_FRENTE", label: "INE, frente", phrase: "el frente de la INE" },
  { value: "INE_REVERSO", label: "INE, reverso", phrase: "el reverso de la INE" },
  { value: "SELFIE", label: "Selfie", phrase: "la selfie" },
  { value: "DATOS", label: "Datos", phrase: "los datos" },
] as const;

/** Motivo mínimo que acepta el servidor para corregir, rechazar o anular al motor. */
export const MIN_REASON = 10;

export const correctionPhrase = (items: string[] = []) =>
  joinEs(items.map((i) => CORRECTION_ITEMS.find((c) => c.value === i)?.phrase ?? i.toLowerCase()));

const pendingFix = (row: Pick<OnboardingCaseView, "correctionItems">, ...items: string[]) =>
  items.some((i) => row.correctionItems?.includes(i));

/** Todas las pruebas están y nada quedó por corregir: le toca a la mesa de control. */
export const inReview = (row: OnboardingCaseView) =>
  !isClosed(row) && hasConsent(row) && hasIne(row) && row.hasSelfie && !row.correctionItems?.length;

const hasIne = (row: Pick<OnboardingCaseView, "hasIneFront" | "hasIneBack">) => row.hasIneFront && row.hasIneBack;

/** ¿Hay un motor biométrico real? Sin motor (`noop`) la decisión es de RH, como documenta el alta. */
export function hasEngine(row: Pick<OnboardingCaseView, "biometricEngine">): boolean {
  return (row.biometricEngine ?? "noop") !== "noop";
}

/**
 * Qué modo de revisión aplicaría el servidor al habilitar: `engine` si el motor confirmó, `manual`
 * si no hay motor, y `needs-override` si el motor corrió y no pasó (solo se habilita anulando).
 */
export function predictReviewMode(
  row: Pick<OnboardingCaseView, "livenessOk" | "faceMatchOk" | "biometricEngine">,
): ReviewMode | "needs-override" {
  if (row.livenessOk && row.faceMatchOk) return "engine";
  return hasEngine(row) ? "needs-override" : "manual";
}

export const REVIEW_MODE_TEXT: Record<ReviewMode, { label: string; detail: string }> = {
  engine: { label: "Confirmada por el motor biométrico", detail: "El motor confirmó la prueba de vida y el rostro." },
  manual: { label: "Revisión manual", detail: "No había motor biométrico: decidió RH." },
  "manual-override": {
    label: "Anulación manual con motivo",
    detail: "El motor no confirmó y RH habilitó de todos modos, dejando su motivo.",
  },
};

export type BiometricOutcome =
  | { kind: "pending"; title: string; detail: string }
  | { kind: "engine-pass"; title: string; detail: string }
  | { kind: "engine-fail"; title: string; detail: string }
  | { kind: "no-engine"; title: string; detail: string };

/** Lo que dijo (o no dijo) la biometría, sin adornar: sin motor no hay veredicto automático. */
export function biometricOutcome(row: OnboardingCaseView): BiometricOutcome {
  if (!row.hasSelfie) {
    return { kind: "pending", title: "Aún no hay prueba de vida", detail: "Captura la selfie con la cámara para continuar." };
  }
  if (row.livenessOk && row.faceMatchOk) {
    const score = typeof row.faceMatchScore === "number" ? ` (coincidencia ${Math.round(row.faceMatchScore * 100)} %)` : "";
    return {
      kind: "engine-pass",
      title: "El motor confirmó la identidad",
      detail: `Prueba de vida y coincidencia del rostro correctas${score}.`,
    };
  }
  if (!hasEngine(row)) {
    return { kind: "no-engine", title: "Sin motor biométrico configurado", detail: "Revisión manual: la decisión es de RH." };
  }
  return {
    kind: "engine-fail",
    title: "El motor no confirmó la identidad",
    detail: [
      row.livenessOk ? null : "La prueba de vida no pasó.",
      row.faceMatchOk ? null : "El rostro no coincidió con la INE.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

export type StepState = "done" | "current" | "todo" | "stopped";

export interface OnboardingStep {
  id: "consent" | "ine" | "liveness" | "review" | "enabled";
  label: string;
  state: StepState;
  /** Lo que realmente pasó (o falta) en este paso. */
  detail: string;
}

/** Los cinco pasos del alta con su estado real. En un alta rechazada lo pendiente queda "detenido". */
export function onboardingSteps(row: OnboardingCaseView): OnboardingStep[] {
  const rejected = row.status === "RECHAZADO";
  const enabled = row.status === "HABILITADO";
  const consent = hasConsent(row);
  const ine = hasIne(row);

  const fixIne = !rejected && pendingFix(row, "INE_FRENTE", "INE_REVERSO");
  const fixSelfie = !rejected && pendingFix(row, "SELFIE");

  const done = [consent, ine && !fixIne, row.hasSelfie && !fixSelfie, enabled, enabled];
  const raw: Omit<OnboardingStep, "state">[] = [
    {
      id: "consent",
      label: "Consentimiento",
      detail: consent ? `Aceptado${row.biometricConsentVersion ? `, versión ${row.biometricConsentVersion}` : ""}.` : "Falta el consentimiento del titular.",
    },
    {
      id: "ine",
      label: "INE",
      detail: fixIne
        ? `Falta corregir ${correctionPhrase(row.correctionItems?.filter((i) => i.startsWith("INE_")))}.`
        : ine
          ? "Frente y reverso guardados."
          : row.hasIneFront
            ? "Falta el reverso."
            : row.hasIneBack
              ? "Falta el frente."
              : "Falta cargar frente y reverso.",
    },
    { id: "liveness", label: "Prueba de vida", detail: fixSelfie ? "Falta repetir la selfie." : row.hasSelfie ? "Selfie capturada." : "Falta capturar la selfie." },
    {
      id: "review",
      label: "Revisión de RH",
      detail: enabled
        ? "RH tomó la decisión."
        : row.correctionItems?.length
          ? "RH pidió una corrección."
          : "Otra persona de RH debe compararla y decidir.",
    },
    { id: "enabled", label: "Firma habilitada", detail: enabled ? "La persona ya puede firmar." : "Aún no puede firmar." },
  ];

  let firstOpen = done.findIndex((d) => !d);
  if (firstOpen === -1) firstOpen = done.length;
  return raw.map((step, i) => {
    if (done[i]) return { ...step, state: "done" };
    // Un alta habilitada ya no tiene un paso "en curso": si falta un registro (altas anteriores a
    // la bitácora), se dice sin fingir que está pendiente.
    if (enabled) return { ...step, state: "todo", detail: "Sin registro en el sistema." };
    return { ...step, state: rejected ? "stopped" : i === firstOpen ? "current" : "todo" };
  });
}

/** "a", "a y b", "a, b y c". */
export function joinEs(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

export interface OnboardingNext {
  /** El caso espera una decisión de RH (no solo captura de datos). */
  needsRh: boolean;
  sentence: string;
}

/** Una frase que dice qué sigue, para leer la lista de un vistazo. */
export function nextAction(row: OnboardingCaseView): OnboardingNext {
  if (row.status === "RECHAZADO") return { needsRh: false, sentence: "Alta rechazada" };
  if (row.status === "HABILITADO") {
    return { needsRh: false, sentence: row.enabledSignerId ? `Ya puede firmar como ${row.enabledSignerId}` : "Ya puede firmar" };
  }
  if (!hasConsent(row)) return { needsRh: false, sentence: "Falta el consentimiento del titular" };
  const missing: string[] = [];
  if (!hasIne(row)) missing.push("la INE");
  if (!row.hasSelfie) missing.push("la prueba de vida");
  if (missing.length) return { needsRh: false, sentence: `Falta capturar ${joinEs(missing)}` };
  if (row.correctionItems?.length) return { needsRh: false, sentence: `Falta corregir ${correctionPhrase(row.correctionItems)}` };
  if (row.reviewBlock) return { needsRh: false, sentence: "La debe revisar otra persona de RH" };
  return { needsRh: true, sentence: "Espera tu revisión en la mesa de control" };
}

export interface OnboardingGroups {
  action: OnboardingCaseView[];
  capture: OnboardingCaseView[];
  closed: OnboardingCaseView[];
}

/** Reparte las altas por lo que debe hacer RH: decidir, esperar captura, o ya cerradas. */
export function groupOnboarding(rows: OnboardingCaseView[] = []): OnboardingGroups {
  const groups: OnboardingGroups = { action: [], capture: [], closed: [] };
  const sorted = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const row of sorted) {
    if (isClosed(row)) groups.closed.push(row);
    else if (nextAction(row).needsRh) groups.action.push(row);
    else groups.capture.push(row);
  }
  return groups;
}

export interface OnboardingAuditEvent {
  action: string;
  actorId: string;
  actorName?: string | null;
  createdAt: string;
  payload?: Record<string, unknown> | null;
}

export interface OnboardingAuditLine {
  title: string;
  /** Datos del evento en una línea corta (nunca PII: el servidor no la guarda en la bitácora). */
  detail?: string;
  /** Decisión humana de RH: se destaca en la línea de tiempo. */
  human: boolean;
  actor: string;
}

const EVIDENCE_TEXT: Record<string, string> = {
  "ine-front": "el frente de la INE",
  "ine-back": "el reverso de la INE",
  selfie: "la selfie",
};

/** Abrir un alta en la mesa consulta varias imágenes seguidas: en la historia se leen como una sola línea. */
export function foldViews(events: OnboardingAuditEvent[]): OnboardingAuditEvent[] {
  const out: OnboardingAuditEvent[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (
      e.action === "EVIDENCE_VIEWED" &&
      last?.action === "EVIDENCE_VIEWED" &&
      last.actorId === e.actorId &&
      Math.abs(Date.parse(e.createdAt) - Date.parse(last.createdAt)) < 60_000
    ) {
      const parts = new Set([...(last.payload?.parts as string[]), String(e.payload?.part)]);
      out[out.length - 1] = { ...last, payload: { parts: Object.keys(EVIDENCE_TEXT).filter((k) => parts.has(k)) } };
    } else out.push(e.action === "EVIDENCE_VIEWED" ? { ...e, payload: { parts: [String(e.payload?.part)] } } : e);
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Evento de auditoría del alta en español, con lo que el servidor guardó en su `payload`. */
export function onboardingAuditLine(e: OnboardingAuditEvent): OnboardingAuditLine {
  const p = e.payload ?? {};
  const actor = e.actorName?.trim() || e.actorId;
  const short = (h?: string) => (h ? `${h.slice(0, 8)}…${h.slice(-4)}` : undefined);

  switch (e.action) {
    case "ONBOARDING_CREATED":
      return { title: "Alta iniciada", human: false, actor };
    case "BIOMETRIC_CONSENT_ACCEPTED": {
      const v = str(p.version) ?? str(p.consentVersion);
      return { title: "Consentimiento biométrico aceptado", detail: v ? `versión ${v}` : undefined, human: false, actor };
    }
    case "INE_CAPTURED":
      return { title: "INE capturada", detail: str(p.ineHash) ? `hash ${short(str(p.ineHash))}` : undefined, human: false, actor };
    case "LIVENESS_CAPTURED": {
      const engine = str(p.engine) ?? "noop";
      return {
        title: "Prueba de vida capturada",
        detail: engine === "noop" ? "motor: ninguno" : `motor: ${engine}`,
        human: false,
        actor,
      };
    }
    case "INE_VERIFIED":
      return { title: p.auto === true ? "INE verificada automáticamente" : "INE verificada por RH", human: p.auto !== true, actor };
    case "INE_CHECK_FAILED":
      return { title: "La verificación de la INE no pasó", human: true, actor };
    case "SIGNER_ENABLED": {
      const mode = str(p.reviewMode) as ReviewMode | undefined;
      const text = mode ? REVIEW_MODE_TEXT[mode] : undefined;
      const notes = str(p.overrideNotes) ?? str(p.notes);
      return {
        title: "Alta aprobada, firma habilitada",
        detail: [text ? `modo: ${text.label.toLowerCase()}` : undefined, notes ? `motivo: ${notes}` : undefined]
          .filter(Boolean)
          .join(" · ") || undefined,
        human: true,
        actor,
      };
    }
    case "ONBOARDING_UPDATED": {
      const FIELD: Record<string, string> = { kind: "tipo", fullName: "nombre", email: "correo", curp: "CURP", rfc: "RFC" };
      const fields = Array.isArray(p.fields) ? (p.fields as unknown[]).map((f) => FIELD[String(f)] ?? String(f)) : [];
      return {
        title: "Datos corregidos",
        detail:
          [fields.length ? joinEs(fields) : undefined, p.ineVerificationReset === true ? "la INE debe verificarse otra vez" : undefined]
            .filter(Boolean)
            .join(" · ") || undefined,
        human: true,
        actor,
      };
    }
    case "CORRECTION_REQUESTED": {
      const items = Array.isArray(p.items) ? correctionPhrase((p.items as unknown[]).map(String)) : "";
      return { title: items ? `Se pidió corregir ${items}` : "Se pidió una corrección", detail: str(p.notes), human: true, actor };
    }
    case "CORRECTION_RESUBMITTED":
      return { title: "Volvió a revisión sin cambios", detail: str(p.notes), human: true, actor };
    case "EVIDENCE_VIEWED": {
      const parts = Array.isArray(p.parts) ? (p.parts as unknown[]).map(String) : [String(p.part)];
      return { title: `Consultó ${joinEs(parts.map((x) => EVIDENCE_TEXT[x] ?? x))}`, human: false, actor };
    }
    case "ONBOARDING_REJECTED":
      return { title: p.previousStatus === "HABILITADO" ? "Firma revocada" : "Alta rechazada", detail: str(p.notes), human: true, actor };
    default:
      return {
        title: e.action.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
        human: false,
        actor,
      };
  }
}

/** El modo de revisión con el que se habilitó, tomado del evento SIGNER_ENABLED de la auditoría. */
export function enabledReviewMode(events: OnboardingAuditEvent[]): { mode: ReviewMode; notes?: string; actor: string } | null {
  const e = [...events].reverse().find((x) => x.action === "SIGNER_ENABLED");
  const mode = str(e?.payload?.reviewMode) as ReviewMode | undefined;
  if (!e || !mode || !(mode in REVIEW_MODE_TEXT)) return null;
  return { mode, notes: str(e.payload?.overrideNotes), actor: e.actorName?.trim() || e.actorId };
}

export type QueueTone = "dark" | "neutral" | "good" | "bad";

/** Etiqueta corta para la fila de la cola: qué le toca a cada persona, en dos o tres palabras. */
export function queueTag(row: OnboardingCaseView): {
  label: string;
  tone: QueueTone;
} {
  if (row.status === "HABILITADO") return { label: "Habilitada", tone: "good" };
  if (row.status === "RECHAZADO") return { label: "Rechazada", tone: "bad" };
  if (!hasConsent(row)) return { label: "Sin consentimiento", tone: "neutral" };
  if (!hasIne(row)) return { label: "Falta INE", tone: "neutral" };
  if (!row.hasSelfie) return { label: "Falta prueba de vida", tone: "neutral" };
  if (row.correctionItems?.length) return { label: "Por corregir", tone: "bad" };
  return row.reviewBlock ? { label: "Revisa otra persona", tone: "neutral" } : { label: "Por revisar", tone: "dark" };
}

/** Iniciales para el avatar: primera letra del nombre y del primer apellido. */
export function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const second = (parts.length >= 3 ? parts[parts.length - 2] : parts.length === 2 ? parts[1] : "")?.[0] ?? "";
  return (first + second).toUpperCase();
}

/**
 * Reparte un nombre escrito de corrido en nombre(s) y apellidos, como suele escribirse en México:
 * con tres palabras o más, las dos últimas son los apellidos. Solo prellena el formulario; se corrige ahí.
 */
export function splitFullName(text: string): {
  givenNames: string;
  lastName: string;
  secondLastName: string;
} {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { givenNames: parts[0] ?? "", lastName: "", secondLastName: "" };
  if (parts.length === 2)
    return {
      givenNames: parts[0] ?? "",
      lastName: parts[1] ?? "",
      secondLastName: "",
    };
  return {
    givenNames: parts.slice(0, -2).join(" "),
    lastName: parts[parts.length - 2] ?? "",
    secondLastName: parts[parts.length - 1] ?? "",
  };
}
