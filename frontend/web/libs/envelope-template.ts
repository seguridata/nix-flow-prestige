import type { OtpChannel, SignatureMethod, SigningOrder } from "@/libs/types";

/** Defaults reutilizables que devuelve `GET /signature-requests/templates`. */
export interface EnvelopeTemplate {
  id: string;
  tenantId: string;
  name: string;
  order: SigningOrder;
  otpChannel: OtpChannel;
  requireIdScan: boolean;
  allowedMethods: SignatureMethod[];
  requirePasskey: boolean;
  slaHours: number;
  createdAt: string;
}

/** Lo que el wizard de envío muestra y manda. Un override explícito gana sobre la plantilla. */
export interface EnvelopeDraft {
  methods: SignatureMethod[];
  sequential: boolean;
  otpChannel: OtpChannel;
  requireIdScan: boolean;
  requirePasskey: boolean;
  slaHours: number;
}

export const ENVELOPE_METHOD_OPTIONS: { value: SignatureMethod; label: string }[] = [
  { value: "DIGITAL", label: "Digital" },
  { value: "AUTOGRAFA", label: "Autógrafa" },
  { value: "BIOMETRICA", label: "Biométrica" },
  { value: "ACCEPT", label: "Acepto" },
  { value: "PASSKEY", label: "Passkey" },
  { value: "CERTIFICADO_UNICO", label: "Certificado de un solo uso" },
  { value: "SSH", label: "Llave SSH" },
  { value: "VIDEOFIRMA", label: "Videofirma" },
  // Siempre al final: nunca es la primera opción (todo o nada, ver `libs/multilateral-methods.ts`).
  { value: "MULTILATERAL", label: "Firma avanzada" },
];

export const OTP_OPTIONS: { value: OtpChannel; label: string; hint: string }[] = [
  { value: "NONE", label: "Sin código", hint: "No se pide código antes de firmar." },
  { value: "EMAIL", label: "Código por correo", hint: "Cada firmante recibe un código de 6 dígitos en su correo." },
  { value: "TOTP", label: "App autenticadora", hint: "Solo usuarios internos con su app activada en «Mi seguridad»." },
];

/** Plazo para firmar: el BFF guarda horas; la web deja elegir horas o días. */
export type SlaUnit = "hours" | "days";
export const MAX_SLA_HOURS = 8760;

export function slaToParts(hours: number): { value: number; unit: SlaUnit } {
  return hours >= 24 && hours % 24 === 0 ? { value: hours / 24, unit: "days" } : { value: hours, unit: "hours" };
}

export function partsToSla(value: number, unit: SlaUnit): number {
  const hours = Math.round(unit === "days" ? value * 24 : value);
  return Math.min(Math.max(hours, 1), MAX_SLA_HOURS);
}

export function describeSla(hours: number): string {
  const { value, unit } = slaToParts(hours);
  if (unit === "days") return `${value} ${value === 1 ? "día" : "días"}`;
  return `${value} ${value === 1 ? "hora" : "horas"}`;
}

export function applyEnvelopeTemplate(template: EnvelopeTemplate): EnvelopeDraft {
  return {
    methods: [...template.allowedMethods],
    sequential: template.order === "SECUENCIAL",
    otpChannel: template.otpChannel ?? "NONE",
    requireIdScan: Boolean(template.requireIdScan),
    requirePasskey: template.requirePasskey,
    slaHours: template.slaHours,
  };
}

export function draftToTemplateBody(name: string, draft: EnvelopeDraft) {
  return {
    name: name.trim(),
    order: (draft.sequential ? "SECUENCIAL" : "PARALELO") as SigningOrder,
    otpChannel: draft.otpChannel,
    requireIdScan: draft.requireIdScan,
    allowedMethods: draft.methods,
    requirePasskey: draft.requirePasskey,
    slaHours: draft.slaHours,
  };
}
