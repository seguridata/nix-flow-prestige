import { apiClient } from "./api-client";
import type { Flow } from "@/libs/flow";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatProposal {
  kind: "flow" | "template";
  name: string;
  description: string | null;
  flow: Flow;
  status: "PROPUESTA";
}

/** Enlace interno a la pantalla donde la persona hace la acción (p. ej. firmar). Lo genera el servidor, no el modelo. */
export interface ChatLink {
  label: string;
  href: string;
}

export type ChatActionType = "crear_expediente" | "llenar_formato" | "cancelar_solicitud";

export interface ChatActionField {
  key: string;
  label: string;
  type: "text" | "date" | "number" | "select";
  required: boolean;
  options?: string[];
  value: string;
  prefill?: string;
}

/** Acción que el asistente PROPONE. No se ejecuta hasta que la persona pulsa «Confirmar», por la ruta normal de la web. */
export interface ChatAction {
  type: ChatActionType;
  title: string;
  summary: string[];
  warnings: string[];
  ready: boolean;
  destructive: boolean;
  link?: ChatLink;
  payload: { title?: string; folderId?: string; requestId?: string; templateId?: string };
  fields?: ChatActionField[];
  askSteps?: { stepId: string; label: string; prompt: string; hint?: string }[];
}

export interface ChatReply {
  reply: string;
  proposals: ChatProposal[];
  rejected: string[];
  warnings: string[];
  links?: ChatLink[];
  actions?: ChatAction[];
  /** Consultas que hizo el asistente (solo nombres), para transparencia. */
  tools?: string[];
  notice: string;
  meta: { model: string | null };
}

export interface SavedDraft {
  kind: "flow" | "template";
  status: "BORRADOR";
  published: false;
  key?: string;
  version?: number;
  id?: string;
  name: string;
}

/** El historial lo guarda el navegador y se reenvía acotado; el servidor no guarda conversaciones. */
export const sendChatMessage = (message: string, history: ChatTurn[], conversationId: string) =>
  apiClient.post<ChatReply>("/chat/messages", { message, history: history.slice(-10), conversationId });

/** Guarda una propuesta como borrador. Nunca publica: publicar es una acción humana en Flujos o Formatos. */
export const saveChatDraft = (p: ChatProposal, conversationId: string) =>
  apiClient.post<SavedDraft>("/chat/drafts", {
    kind: p.kind,
    name: p.name,
    description: p.description ?? undefined,
    flow: p.flow,
    conversationId,
  });

/** Constancia de que una acción del chat se confirmó (la acción ya se ejecutó por su ruta normal). Falla en silencio. */
export const logChatAction = (body: { type: ChatActionType; ok: boolean; ref?: string; conversationId?: string }) =>
  apiClient.post<{ recorded: boolean }>("/chat/actions/log", body).catch(() => undefined);
