import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AI_NOTICE, AiDraftLabel, ChatPanel } from "@/components/chat/chat-panel";
import { sendChatMessage } from "@/services/chat-service";
import { useCompanion } from "@/store/companion-store";

vi.mock("@/services/chat-service", () => ({ sendChatMessage: vi.fn(), saveChatDraft: vi.fn(), logChatAction: vi.fn() }));

describe("ChatPanel", () => {
  it("la etiqueta de IA dice que requiere revisión humana (texto, no solo color)", () => {
    render(<AiDraftLabel />);
    expect(screen.getByText(AI_NOTICE)).toBeInTheDocument();
    expect(AI_NOTICE).toMatch(/requiere revisión humana/);
  });

  const panel = (props: React.ComponentProps<typeof ChatPanel> = {}) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatPanel {...props} />
      </QueryClientProvider>,
    );

  beforeEach(() => useCompanion.setState({ entries: [], thinking: false, wantsFocus: false }));

  it("sin rol admin muestra ejemplos de consulta, sin el de armar un flujo", () => {
    panel();
    expect(screen.getByRole("button", { name: "¿Qué tengo pendiente de firmar?" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /arma un flujo/i })).not.toBeInTheDocument();
  });

  it("dice que contesta una IA y que nada se ejecuta sin confirmar", () => {
    panel();
    expect(screen.getByText(/contesta una ia/i)).toHaveTextContent(/nada se ejecuta sin que lo confirmes/i);
  });

  it("guarda la conversación fuera del panel: sigue ahí al volver a montarlo", async () => {
    vi.mocked(sendChatMessage).mockResolvedValue({ reply: "Te toca el contrato de Altavista.", proposals: [], warnings: [], rejected: [], links: [{ href: "//fuera.example", label: "Fuera" }] } as never);
    const first = panel();
    fireEvent.click(screen.getByRole("button", { name: "¿Qué tengo pendiente de firmar?" }));
    expect(await screen.findByText("Te toca el contrato de Altavista.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Fuera" })).not.toBeInTheDocument();
    first.unmount();
    panel();
    expect(screen.getByText("Te toca el contrato de Altavista.")).toBeInTheDocument();
  });
});
