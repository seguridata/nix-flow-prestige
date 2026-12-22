import type { InboxItem } from "@/services/inbox-service";

/** Estados en los que el sobre ya no admite más firmas. */
const CLOSED = new Set(["COMPLETADA", "RECHAZADA", "CANCELADA", "EXPIRADA"]);

export interface EnvelopeRow extends InboxItem {
  /** El usuario de la bandeja debe firmar ahora (le toca su turno). */
  actionable: boolean;
  /** El usuario de la bandeja es quien envió el sobre. */
  mine: boolean;
}

/**
 * Categorías de la Bandeja. Son excluyentes y van en orden de prioridad: si un sobre cabe en dos,
 * se queda en la primera (lo envié yo y me toca firmar => «Requiere mi acción»).
 */
export interface EnvelopeGroups {
  /** Me toca firmar ahora (como firmante o como delegado). */
  action: EnvelopeRow[];
  /** Lo envié yo y sigue abierto: seguimiento y cancelación. */
  sent: EnvelopeRow[];
  /** Soy firmante, ya firmé o aún no es mi turno, y el sobre sigue abierto. */
  waiting: EnvelopeRow[];
  /** Completado, rechazado, cancelado o vencido: ya no admite firmas. */
  closed: EnvelopeRow[];
}

export type EnvelopeCategory = keyof EnvelopeGroups;

/** Nombre visible de cada categoría, en el orden en que se muestran. */
export const ENVELOPE_CATEGORIES: { id: EnvelopeCategory; label: string }[] = [
  { id: "action", label: "Requiere mi acción" },
  { id: "waiting", label: "En espera de otros" },
  { id: "sent", label: "Enviados por mí" },
  { id: "closed", label: "Terminados" },
];

type Signer = NonNullable<InboxItem["signers"]>[number];

export function signerLabel(s: Signer): string {
  return s.name?.trim() || s.signerId;
}

export const isClosedStatus = (status: string) => CLOSED.has(status);

/** Categoría de un sobre ya unido (ver `groupEnvelopes`). */
export function envelopeCategory(row: Pick<EnvelopeRow, "actionable" | "mine" | "status">): EnvelopeCategory {
  if (row.actionable) return "action";
  if (CLOSED.has(row.status)) return "closed";
  return row.mine ? "sent" : "waiting";
}

/**
 * Une lo que me toca firmar (`/me/inbox`) con lo que envié (`/me/sent`), sin duplicar
 * el mismo sobre, y lo reparte en las categorías de la Bandeja. Ambas fuentes ya vienen
 * filtradas por participación en el BFF (lo que envié, o donde soy firmante o delegado).
 */
export function groupEnvelopes(inbox: InboxItem[] = [], sent: InboxItem[] = []): EnvelopeGroups {
  const byId = new Map<string, EnvelopeRow>();
  for (const item of sent) {
    byId.set(item.signatureRequestId, { ...item, actionable: false, mine: true });
  }
  for (const item of inbox) {
    // Solo cuenta como acción si la bandeja trae mi turno explícito; un sobre cerrado nunca la pide.
    const actionable = item.myStatus === "PENDIENTE" && item.myTurn === true && !CLOSED.has(item.status);
    const prev = byId.get(item.signatureRequestId);
    byId.set(item.signatureRequestId, { ...(prev ?? item), ...item, actionable, mine: prev?.mine ?? false });
  }
  const groups: EnvelopeGroups = { action: [], sent: [], waiting: [], closed: [] };
  const rows = [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const row of rows) groups[envelopeCategory(row)].push(row);
  return groups;
}

/** Una frase en lenguaje claro que dice en qué punto está el sobre y qué falta. */
export function statusSentence(row: Pick<InboxItem, "status" | "signers" | "currentSignerId" | "order"> & { actionable?: boolean }): string {
  const signers = row.signers ?? [];
  const total = signers.length;
  const signed = signers.filter((s) => s.status === "FIRMADO").length;
  const rejected = signers.find((s) => s.status === "RECHAZADO");

  if (row.status === "COMPLETADA") return total > 0 ? `Firmas completas (${signed} de ${total})` : "Firmas completas";
  if (row.status === "RECHAZADA") return rejected ? `Rechazado por ${signerLabel(rejected)}` : "Rechazado";
  if (row.status === "CANCELADA") return "Cancelado por el remitente";
  if (row.status === "EXPIRADA") return total > 0 ? `Venció con ${signed} de ${total} firmas` : "Venció sin completarse";
  if (row.actionable) return total > 1 ? `Te toca firmar · faltan ${total - signed} de ${total} firmas` : "Te toca firmar";

  const pending = signers.filter((s) => s.status === "PENDIENTE");
  if (total === 0) return "Sin firmantes";
  if (row.order === "SECUENCIAL") {
    const current = signers.find((s) => s.signerId === row.currentSignerId) ?? pending[0];
    return current ? `Esperando a ${signerLabel(current)} · ${signed} de ${total} firmas` : `${signed} de ${total} firmas`;
  }
  const [only] = pending;
  if (pending.length === 1 && only) return `Falta ${signerLabel(only)} · ${signed} de ${total} firmas`;
  return `Faltan ${pending.length} de ${total} firmas`;
}

/** `9f3a7c1b…c21e`: lo bastante largo para reconocerlo, lo bastante corto para leerlo. */
export function shortHash(hash: string | null | undefined, head = 8, tail = 4): string {
  if (!hash) return "—";
  return hash.length <= head + tail + 1 ? hash : `${hash.slice(0, head)}…${tail > 0 ? hash.slice(-tail) : ""}`;
}

const AUDIT_LABELS: Record<string, string> = {
  DOC_UPLOADED: "Documento subido",
  DOC_FROZEN: "Documento congelado",
  REQUEST_CREATED: "Sobre enviado a firma",
  DOCUMENT_VIEWED: "Documento abierto por quien firma",
  INVITE_RESENT: "Enlace de firma reenviado",
  CONSENT_ACCEPTED: "Consentimiento aceptado",
  SIGNATURE_APPLIED: "Firma aplicada",
  PASSKEY_ASSERTED: "Passkey verificada",
  REQUEST_REJECTED: "Documento rechazado",
  REQUEST_CANCELLED: "Sobre cancelado",
  REQUEST_COMPLETED: "Todas las firmas completas",
  EVIDENCE_SEALED: "Expediente sellado",
  DELEGATED: "Firma delegada",
  ATTACHMENTS_ADDED: "Anexos agregados",
  LOOKUP_RESOLVED: "Datos completados desde una tabla",
  OTP_SENT: "Código de verificación enviado",
  OTP_VERIFIED: "Código de verificación comprobado",
  TOTP_ENROLLED: "App autenticadora activada",
  ID_CAPTURED: "Identificación capturada",
  REQUEST_EXPIRED: "Solicitud vencida",
  SIGNATURE_FAILED: "Intento de firma sin éxito",
  SIGNATURE_PENDING: "Firma en proceso",
  SIGNATURE_STEP_APPLIED: "Una de sus firmas aplicada",
  SIGNATURE_TURN: "Turno de firma avisado",
  SIGNED_COPY_DOWNLOADED: "Copia firmada descargada",
  SIGNING_SESSION_OPENED: "Sesión de firma iniciada",
  SIGNING_SESSION_PASSKEY_VERIFIED: "Passkey verificada en la sesión",
  SIGNATURE_REMINDER: "Recordatorio enviado",
  SIGNATURE_ESCALATED: "Aviso por falta de respuesta",
  SEALED: "Expediente sellado",
  BIOMETRIC_CONSENT_ACCEPTED: "Aceptó el uso de sus datos biométricos",
  INE_CAPTURED: "INE capturada",
  LIVENESS_CAPTURED: "Prueba de vida capturada",
  IDENTITY_VERIFICATION_SUBMITTED: "Identidad enviada a comprobar",
  IDENTITY_VERIFIED: "Identidad comprobada",
};

/** Etiqueta en español de un evento de auditoría; si no la conocemos, se humaniza el código. */
export function auditLabel(action: string): string {
  return AUDIT_LABELS[action] ?? action.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** Qué es el sobre para quien lo mira, en una palabra. */
export function envelopeKind(row: Pick<EnvelopeRow, "actionable" | "mine" | "status">): { label: string; tone: "dark" | "neutral" | "good" | "bad" } {
  if (row.actionable) return { label: "Firma", tone: "dark" };
  if (row.status === "COMPLETADA") return { label: "Completado", tone: "good" };
  if (row.status === "EXPIRADA") return { label: "Vencido", tone: "bad" };
  if (row.status === "RECHAZADA") return { label: "Rechazado", tone: "bad" };
  if (row.status === "CANCELADA") return { label: "Cancelado", tone: "neutral" };
  return { label: row.mine ? "Enviado" : "En espera", tone: "neutral" };
}
