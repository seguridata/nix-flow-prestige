import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { BrandHeader, BrandSupport } from "@/components/signature/brand-header";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("BrandHeader", () => {
  it("sin marca del tenant muestra Prestige", () => {
    render(<BrandHeader branding={null} />);
    expect(screen.getByText("Prestige")).toBeTruthy();
    expect(screen.getByText("por SeguriData")).toBeTruthy();
  });

  it("con marca del tenant muestra su nombre, su logo y la línea de su color", () => {
    const { container } = render(
      <BrandHeader branding={{ displayName: "Acme", primaryColor: "#123456", accentColor: "#ABCDEF", logoDataUrl: PNG, source: "tenant" }} />,
    );
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(screen.getByText(/firma con Prestige/)).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("src")).toBe(PNG);
    expect((container.querySelector("header") as HTMLElement).style.borderBottomColor).toBe("rgb(18, 52, 86)");
  });

  it("ignora un logo que no sea data URL de imagen permitida", () => {
    const { container } = render(
      <BrandHeader branding={{ displayName: "Acme", primaryColor: "#123456", accentColor: "#ABCDEF", logoDataUrl: "javascript:alert(1)", source: "tenant" }} />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/brand/seguridata-logo.png");
  });

  it("muestra el contacto del tenant solo si lo definió", () => {
    const { rerender } = render(<BrandSupport branding={{ displayName: "Acme", primaryColor: "#123456", accentColor: "#ABCDEF", source: "tenant" }} />);
    expect(screen.queryByText(/Dudas/)).toBeNull();
    rerender(<BrandSupport branding={{ displayName: "Acme", primaryColor: "#123456", accentColor: "#ABCDEF", supportEmail: "firma@acme.mx", source: "tenant" }} />);
    expect(screen.getByRole("link", { name: "firma@acme.mx" }).getAttribute("href")).toBe("mailto:firma@acme.mx");
  });
});
