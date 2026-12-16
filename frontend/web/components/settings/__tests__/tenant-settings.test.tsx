import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const saveBranding = vi.fn(async () => ({}));
vi.mock("@/services/tenant-settings-service", async (orig) => ({
  ...(await orig<typeof import("@/services/tenant-settings-service")>()),
  saveBranding: (...a: unknown[]) => saveBranding(...(a as [])),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BrandingForm, PlanUsage, TenantExport, formatBytes } from "@/components/settings/tenant-settings";

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const DEFAULT = { displayName: "Prestige", primaryColor: "#191919", accentColor: "#84BD00", source: "default" as const };

describe("Tu empresa", () => {
  beforeEach(() => saveBranding.mockClear());

  it("sin marca propia pide el nombre antes de guardar y luego guarda la marca limpia", async () => {
    wrap(<BrandingForm tenant="acme" current={DEFAULT} />);
    const save = screen.getByRole("button", { name: "Guardar marca" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "  Acme  " } });
    fireEvent.change(screen.getByLabelText("Color principal"), { target: { value: "#0a1b2c" } });
    fireEvent.change(screen.getByLabelText(/Correo de contacto/), { target: { value: "firma@acme.mx" } });
    expect(screen.getAllByText("Acme").length).toBeGreaterThan(0); // vista previa
    fireEvent.click(save);
    await waitFor(() =>
      expect(saveBranding).toHaveBeenCalledWith("acme", {
        displayName: "Acme",
        primaryColor: "#0A1B2C",
        accentColor: "#84BD00",
        supportEmail: "firma@acme.mx",
      }),
    );
  });

  it("un color mal escrito bloquea el guardado", () => {
    wrap(<BrandingForm tenant="acme" current={{ ...DEFAULT, displayName: "Acme", source: "tenant" }} />);
    fireEvent.change(screen.getByLabelText("Color de acento"), { target: { value: "verde" } });
    expect(screen.getByText("Usa el formato #RRGGBB.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Guardar marca" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("el uso del plan muestra límites, «sin límite» y el medidor", () => {
    render(
      <PlanUsage
        query={{
          isLoading: false,
          isError: false,
          error: null,
          data: { limits: { maxMembers: 10, maxStorageBytes: 1024 * 1024 }, usage: { tenant: "acme", members: 9, signatureRequestsThisMonth: 4, storageBytes: 512 * 1024 } },
        }}
      />,
    );
    expect(screen.getByText(/sin límite/)).toBeTruthy();
    expect(screen.getByRole("meter", { name: "Usuarios activos" }).getAttribute("aria-valuenow")).toBe("90");
    expect(formatBytes(512 * 1024)).toBe("512 KB");
  });

  it("exportar: descarga todo o solo los datos del propio tenant", () => {
    render(<TenantExport tenant="acme mx" />);
    expect(screen.getByRole("link", { name: /Descargar todo/ }).getAttribute("href")).toBe("/api/bff/admin/tenants/acme%20mx/export");
    expect(screen.getByRole("link", { name: "Solo los datos" }).getAttribute("href")).toBe("/api/bff/admin/tenants/acme%20mx/export?archivos=false");
  });
});
