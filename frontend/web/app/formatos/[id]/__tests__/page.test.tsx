import { Suspense } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UsarFormatoPage from "../page";

const { fetchFormat, previewFormatFlow, instantiateFormat, push, att } = vi.hoisted(() => ({
  fetchFormat: vi.fn(),
  previewFormatFlow: vi.fn(),
  instantiateFormat: vi.fn(),
  push: vi.fn(),
  att: { counts: {} as Record<string, number> },
}));
vi.mock("@/services/formats-service", () => ({ fetchFormat, previewFormatFlow, instantiateFormat }));
vi.mock("@/store/session-store", () => ({ useSession: () => ({ tenantId: "A", signerId: "persona", name: "Persona", email: "p@x.mx", roles: [] }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={String(href)} {...props}>{children}</a> }));
vi.mock("@/components/layout/app-shell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/components/formats/live-preview", () => ({
  LivePreview: ({ onPick }: { onPick: (key: string) => void }) => (
    <button type="button" onClick={() => onPick("proyecto")}>
      hoja: proyecto
    </button>
  ),
}));
vi.mock("@/components/formats/attachments-block", () => ({
  AttachmentRow: ({ spec }: { spec: { key: string; label: string } }) => (
    <div data-target={`anexo:${spec.key}`}>
      <button type="button">subir {spec.label}</button>
    </div>
  ),
  useAttachments: () => ({ counts: att.counts, uploading: false, staged: () => [] }),
}));

const formato = {
  id: "f1",
  name: "Solicitud",
  description: null,
  category: null,
  published: true,
  kind: "FORM",
  pageCount: 1,
  fields: [],
  signatureBoxes: [],
  attachmentSpecs: [{ key: "cot", label: "Cotizaciones", min: 1, max: 3, required: true, accept: ["pdf"], maxSizeMB: 10 }],
  flowKey: null,
  flowVersion: 1,
  methods: ["ACCEPT"],
  otpChannel: "NONE",
  requireIdScan: false,
  requirePasskey: false,
  flow: {
    variables: [
      { key: "motivo", label: "Motivo", type: "text", required: true },
      { key: "proyecto", label: "Proyecto asociado", type: "text", required: false },
    ],
    steps: [],
  },
};

const pasos = [
  { stepId: "1", label: "Solicitar", role: "FIRMANTE", who: { type: "initiator" }, active: true },
  { stepId: "2", label: "Autorizar pago", role: "FIRMANTE", who: { type: "fixed", signerId: "b", name: "Ana Beltrán" }, active: true },
  { stepId: "3", label: "Comprobar viáticos", role: "FIRMANTE", who: { type: "fixed", signerId: "c", name: "Luis" }, active: false },
];

async function abrir() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <Suspense fallback={null}>
          <UsarFormatoPage params={Promise.resolve({ id: "f1" })} />
        </Suspense>
      </QueryClientProvider>,
    );
  });
  await screen.findByRole("heading", { name: "Solicitud" });
}

beforeEach(() => {
  vi.clearAllMocks();
  att.counts = {};
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  fetchFormat.mockResolvedValue(formato);
  previewFormatFlow.mockResolvedValue({ steps: pasos });
  instantiateFormat.mockResolvedValue({ documentId: "d1" });
});

describe("Llenar un formato", () => {
  it("dice qué falta y cada pendiente lleva a su campo", async () => {
    await abrir();
    expect(screen.getByRole("status").textContent).toBe("Faltan 2 datos");
    fireEvent.click(screen.getByRole("button", { name: "Cotizaciones" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "subir Cotizaciones" }));
  });

  it("enviar incompleto no manda nada y lleva al primer dato que falta", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Faltan 2 datos" }));
    expect(instantiateFormat).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText(/^Motivo/));
  });

  it("lo opcional está cerrado y se abre al tocar su lugar en la hoja", async () => {
    await abrir();
    const toggle = screen.getByRole("button", { name: /Datos opcionales/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "hoja: proyecto" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText(/^Proyecto asociado/));
  });

  it("«Quién firma» resume la ruta y al abrirla muestra quién va y quién no", async () => {
    await abrir();
    const toggle = await screen.findByRole("button", { name: /Quién firma.*2 pasos en orden, empieza quien solicita/ });
    fireEvent.click(toggle);
    expect(screen.getByText("Ana Beltrán")).toBeTruthy();
    expect(screen.getByText("No participan con estos datos: Comprobar viáticos.")).toBeTruthy();
  });

  it("completo, se envía y abre el documento", async () => {
    att.counts = { cot: 1 };
    await abrir();
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "Renovar licencias" } });
    expect(screen.getByRole("status").textContent).toBe("Todo listo para enviarse");
    const enviar = screen.getByRole("button", { name: "Enviar a firma" });
    await act(async () => fireEvent.click(enviar));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/documents/d1"), { timeout: 2500 });
    // Mientras se guarda en la carpeta no se puede enviar otra vez.
    fireEvent.click(screen.getByRole("button", { name: "Enviado" }));
    expect(instantiateFormat).toHaveBeenCalledTimes(1);
  });
});
