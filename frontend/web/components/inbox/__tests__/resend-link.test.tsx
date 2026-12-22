import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { resendInvite } = vi.hoisted(() => ({ resendInvite: vi.fn(async () => ({ sentTo: "ext@x.com" })) }));
vi.mock("@/services/signature-requests-service", () => ({ resendInvite }));

import { ResendLink } from "../resend-link";

describe("ResendLink", () => {
  it("reenvía a esa persona y no permite repetirlo enseguida", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ResendLink requestId="r1" signerId="ext@x.com" name="Externa" />
      </QueryClientProvider>,
    );
    const button = screen.getByRole("button", { name: "Reenviar enlace a Externa" });
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toBe("Reenviado"));
    expect(resendInvite).toHaveBeenCalledWith("r1", "ext@x.com");
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
