import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ActionCard } from "@/components/chat/action-card";
import type { ChatAction } from "@/services/chat-service";

const { cancelRequest, createCase, instantiateFormat, logChatAction } = vi.hoisted(() => ({
  cancelRequest: vi.fn(async () => ({})),
  createCase: vi.fn(async () => ({ id: "c1" })),
  instantiateFormat: vi.fn(async () => ({ caseId: "c1", documentId: "d1", signatureRequestId: "r1", steps: [] })),
  logChatAction: vi.fn(async () => undefined),
}));
vi.mock("@/services/signature-requests-service", () => ({ cancelRequest }));
vi.mock("@/services/cases-service", () => ({ createCase }));
vi.mock("@/services/formats-service", () => ({ instantiateFormat }));
vi.mock("@/services/chat-service", () => ({ logChatAction }));
vi.mock("@/services/directory-service", () => ({ fetchColleagues: vi.fn(async () => []) }));

const wrap = (a: ChatAction) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ActionCard action={a} conversationId="conv" />
    </QueryClientProvider>,
  );

const cancel: ChatAction = {
  type: "cancelar_solicitud", title: "Cancelar la solicitud de «Contrato.pdf»", summary: ["No se puede deshacer."], warnings: [],
  ready: true, destructive: true, payload: { requestId: "r1" },
};

beforeEach(() => vi.clearAllMocks());

describe("ActionCard", () => {
  it("no ejecuta nada sin dos clics explícitos (revisar y confirmar)", async () => {
    wrap(cancel);
    expect(cancelRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /cancelar solicitud/i }));
    expect(cancelRequest).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/no se puede deshacer/i);
    fireEvent.click(screen.getByRole("button", { name: /sí, confirmar/i }));
    await waitFor(() => expect(cancelRequest).toHaveBeenCalledWith("r1"));
    await waitFor(() => expect(logChatAction).toHaveBeenCalledWith({ type: "cancelar_solicitud", ok: true, ref: "r1", conversationId: "conv" }));
  });

  it("una acción que no está lista solo ofrece terminar en la pantalla", () => {
    wrap({ ...cancel, type: "llenar_formato", ready: false, destructive: false, warnings: ["Este formato pide anexos"], link: { label: "Abrir el formato", href: "/formatos/t1" } });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: /terminar en la pantalla/i })).toHaveAttribute("href", "/formatos/t1");
  });

  it("un formato no se puede confirmar mientras falten datos obligatorios", async () => {
    wrap({
      type: "llenar_formato", title: "Enviar «Vacaciones»", summary: [], warnings: [], ready: true, destructive: false,
      payload: { templateId: "t1" }, fields: [{ key: "inicio", label: "Inicio", type: "date", required: true, value: "" }], askSteps: [],
    });
    const go = screen.getByRole("button", { name: /revisar y confirmar/i });
    expect(go).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/inicio/i), { target: { value: "2027-01-05" } });
    fireEvent.click(screen.getByRole("button", { name: /revisar y confirmar/i }));
    fireEvent.click(screen.getByRole("button", { name: /^confirmar$/i }));
    await waitFor(() => expect(instantiateFormat).toHaveBeenCalledWith("t1", { values: { inicio: "2027-01-05" }, askedSigners: {}, title: undefined }));
  });
});
