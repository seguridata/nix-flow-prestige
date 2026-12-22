import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DecisionDock } from "@/components/onboarding/decision-dock";
import type { OnboardingCaseView } from "@/libs/onboarding-flow";
import { apiClient } from "@/services/api-client";

vi.mock("@/services/api-client", async (original) => ({ ...(await original<typeof import("@/services/api-client")>()), apiClient: { post: vi.fn() } }));
const post = vi.mocked(apiClient.post);

const row = {
  id: "o1",
  kind: "EMPLEADO",
  status: "EN_REVISION",
  fullName: "Emilio Rosas",
  email: "e@x.mx",
  hasIneFront: true,
  hasIneBack: true,
  hasSelfie: true,
  livenessOk: true,
  faceMatchOk: true,
  biometricEngine: "local",
  biometricConsentAt: "2026-12-20T10:00:00.000Z",
  ineVerified: false,
  requestedByName: "Laura",
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
} as OnboardingCaseView;

const show = (over: Partial<OnboardingCaseView> = {}, seen = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DecisionDock row={{ ...row, ...over }} seen={seen} nextName={null} onNext={() => undefined} onDecided={() => undefined} />
    </QueryClientProvider>,
  );
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  sessionStorage.clear();
  post.mockReset().mockResolvedValue(row);
});

describe("DecisionDock", () => {
  it("aprobar manda la versión que se revisó", async () => {
    show();
    fireEvent.click(button("Aprobar"));
    fireEvent.click(button("Aprobar alta"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/onboarding/o1/actions/enable", expect.objectContaining({ ineReviewed: true, seenUpdatedAt: row.updatedAt })));
    expect(await screen.findByText("Alta aprobada")).toBeTruthy();
  });

  it("sin ver las imágenes no se aprueba", () => {
    show({}, false);
    fireEvent.click(button("Aprobar"));
    expect(button("Aprobar alta")).toHaveProperty("disabled", true);
  });

  it("si el motor no confirmó, aprobar exige motivo", () => {
    show({ faceMatchOk: false });
    fireEvent.click(button("Aprobar"));
    expect(button("Aprobar alta")).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Vino en persona con su INE" } });
    expect(button("Aprobar alta")).toHaveProperty("disabled", false);
  });

  it("rechazar exige motivo", async () => {
    show();
    fireEvent.click(button("Rechazar"));
    expect(button("Rechazar alta")).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "La INE es de otra persona" } });
    fireEvent.click(button("Rechazar alta"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/onboarding/o1/actions/reject", expect.objectContaining({ notes: "La INE es de otra persona" })));
  });

  it("quien pidió el alta no ve botones de decisión", () => {
    show({ reviewBlock: "REQUESTER" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Tú pediste esta alta/)).toBeTruthy();
  });
});
