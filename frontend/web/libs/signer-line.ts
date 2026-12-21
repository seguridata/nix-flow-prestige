import type { SignatureRequest, Signer } from "@/libs/types";

export type SignerLineState = "done" | "now" | "later" | "rejected";

export interface SignerLineItem {
  key: string;
  name: string;
  initials: string;
  me: boolean;
  state: SignerLineState;
  label: string;
}

function initialsOf(text: string): string {
  const parts = text.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toLocaleUpperCase("es-MX") || "?";
}

/**
 * Quién firma, en orden, con lo que le toca a cada quien: ya firmó, firma ahora o después. En paralelo todos los
 * pendientes firman «ahora»; en secuencia solo el primero pendiente.
 */
export function signerLine(request: Pick<SignatureRequest, "order" | "signers">, me: string | null | undefined): SignerLineItem[] {
  const isMe = (s: Signer) => !!me && (s.signerId === me || s.delegatedTo === me);
  const firstPending = request.signers.findIndex((s) => s.status === "PENDIENTE");
  return request.signers.map((s, i) => {
    const name = (isMe(s) ? "Tú" : null) ?? s.delegatedToName ?? s.name ?? s.email ?? s.signerId;
    const rejected = s.status !== "PENDIENTE" && s.status !== "FIRMADO";
    const state: SignerLineState = s.status === "FIRMADO" ? "done" : rejected ? "rejected" : request.order === "PARALELO" || i === firstPending ? "now" : "later";
    const label = { done: "Firmó", now: isMe(s) ? "Te toca" : "Ahora", later: "Después", rejected: "No firmó" }[state];
    return { key: `${s.signerId}-${i}`, name, initials: isMe(s) ? "TÚ" : initialsOf(s.name ?? s.email ?? s.signerId), me: isMe(s), state, label };
  });
}
