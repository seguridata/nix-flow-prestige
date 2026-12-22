import type { SignatureRequest, Signer } from "@/libs/types";

/** «Contrato Altavista.pdf» → «Contrato Altavista»: en los títulos la extensión estorba. */
export const documentName = (filename: string) => filename.replace(/\.pdf$/i, "");

/** El renglón que hoy puede firmar `actorId`: si la firma se delegó, le toca al suplente y ya no al original. */
export function mySigner(signers: Signer[], actorId: string): Signer | undefined {
  return signers.find((s) => (s.delegatedTo ? s.delegatedTo === actorId : s.signerId === actorId));
}

export const signerName = (s: Signer) => s.name ?? s.email ?? s.signerId;
/** Quien firma de verdad: el suplente si la firma se delegó. */
export const actingName = (s: Signer) => (s.delegatedTo ? (s.delegatedToName ?? s.delegatedTo) : signerName(s));

const CLOSED: Record<string, string | undefined> = {
  COMPLETADA: "Todos firmaron.",
  RECHAZADA: "Alguien rechazó el documento y la solicitud se cerró.",
  EXPIRADA: "La solicitud venció sin completarse.",
  CANCELADA: "La solicitud se canceló.",
};

const list = new Intl.ListFormat("es-MX", { type: "conjunction" });

/** Una frase que dice en qué va el documento y qué te toca. */
export function deskSummary(request: SignatureRequest | undefined, me: Signer | undefined, blockedBy: Signer | null): string {
  if (!request) return "Este documento todavía no se envía a firma.";
  const closed = CLOSED[request.status];
  if (closed) return closed;
  if (me?.status === "PENDIENTE") {
    return blockedBy ? `Te toca cuando termine ${actingName(blockedBy)}.` : "Te toca. Lee el documento y firma desde la barra de abajo.";
  }
  const waiting = request.signers.filter((s) => s.status === "PENDIENTE").map(actingName);
  const rest = waiting.length === 0 ? "Ya no falta nadie." : `${waiting.length === 1 ? "Falta" : "Faltan"} ${list.format(waiting)}.`;
  return me?.status === "FIRMADO" ? `Ya firmaste. ${rest}` : rest;
}

/** Lo que dice cada persona en la lista de firmas. */
export function signerState(request: Pick<SignatureRequest, "order" | "signers" | "status">, index: number): "done" | "rejected" | "now" | "later" | "closed" {
  const s = request.signers[index]!;
  if (s.status === "FIRMADO") return "done";
  if (s.status !== "PENDIENTE") return "rejected";
  if (request.status !== "PENDIENTE" && request.status !== "EN_FIRMA") return "closed";
  if (request.order === "PARALELO") return "now";
  return request.signers.findIndex((x) => x.status === "PENDIENTE") === index ? "now" : "later";
}
