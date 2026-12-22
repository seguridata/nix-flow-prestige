"use client";

import { create } from "zustand";

import type { ChatAction, ChatLink, ChatProposal, ChatTurn } from "@/services/chat-service";

export type CompanionTab = "buscar" | "preguntar" | "avisos";

export interface ChatEntry {
  turn: ChatTurn;
  proposals?: ChatProposal[];
  notes?: string[];
  links?: ChatLink[];
  tools?: string[];
  actions?: ChatAction[];
}

const newConversationId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now()));

interface CompanionState {
  open: boolean;
  tab: CompanionTab;
  /** Lo acaban de pedir: el panel lleva el foco a su campo y lo apaga. Al cambiar de pantalla no se roba el foco. */
  wantsFocus: boolean;
  entries: ChatEntry[];
  conversationId: string;
  /** El asistente está contestando. */
  thinking: boolean;
  show: (tab: CompanionTab) => void;
  setTab: (tab: CompanionTab) => void;
  close: () => void;
  focused: () => void;
  add: (entry: ChatEntry) => void;
  setThinking: (thinking: boolean) => void;
  restart: () => void;
}

/**
 * El panel de al lado. Vive fuera de las páginas porque cada una monta su propio encabezado: así sigue abierto,
 * con la misma conversación, al ir de una pantalla a otra. Solo está en memoria: al cerrar sesión se pierde.
 */
export const useCompanion = create<CompanionState>((set) => ({
  open: false,
  tab: "preguntar",
  wantsFocus: false,
  entries: [],
  conversationId: newConversationId(),
  thinking: false,
  show: (tab) => set({ open: true, tab, wantsFocus: true }),
  setTab: (tab) => set({ tab }),
  close: () => set({ open: false }),
  focused: () => set({ wantsFocus: false }),
  add: (entry) => set((s) => ({ entries: [...s.entries, entry] })),
  setThinking: (thinking) => set({ thinking }),
  restart: () => set({ entries: [], conversationId: newConversationId(), wantsFocus: true }),
}));
