import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { HowToSign } from "@/components/signature/how-to-sign";
import { planSigning } from "@/libs/signing-plan";
import type { PublicLinkContext } from "@/services/public-sign-service";

const ctx = (over: Partial<PublicLinkContext> = {}) => ({ requirePasskey: false, otpChannel: "NONE", ...over }) as PublicLinkContext;

describe("HowToSign", () => {
  it("con una sola firma explica qué se hace, sin numerar", () => {
    render(<HowToSign plan={planSigning({ requestMethods: ["AUTOGRAFA"] })} ctx={ctx()} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText(/Dibujas tu firma/)).toBeInTheDocument();
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });

  it("pone primero las verificaciones y después cada firma que falta, en orden", () => {
    const plan = planSigning({ rule: [["AUTOGRAFA"], ["DIGITAL"]], completed: [] });
    render(<HowToSign plan={plan} ctx={ctx({ otpChannel: "EMAIL" })} />);
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items[0]).toContain("Código por correo");
    expect(items[1]).toContain("Autógrafa");
    expect(items[2]).toContain("Firma digital");
  });

  it("omite lo que ya se firmó y avisa cuando se puede elegir", () => {
    const plan = planSigning({ rule: [["AUTOGRAFA"], ["ACCEPT", "MULTILATERAL"]], pending: [["ACCEPT", "MULTILATERAL"]], completed: ["AUTOGRAFA"] });
    render(<HowToSign plan={plan} ctx={ctx()} />);
    expect(screen.queryByText("Autógrafa")).not.toBeInTheDocument();
    expect(screen.getByText("Elige una de estas formas:")).toBeInTheDocument();
    expect(screen.getByText(/\.cer/)).toBeInTheDocument();
  });
});
