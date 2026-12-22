import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import NewSignatureRequestPage from "@/app/new/page";

const push = vi.fn();
const createSignatureRequest = vi.fn<(body: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({ id: "s1" }));
const createEnvelopeTemplate = vi.fn<(body: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({ id: "t2" }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/layout/app-shell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
// pdfjs necesita un worker y un lienzo reales; aquí importa el recorrido.
vi.mock("@/components/new/pdf-preview", () => ({ default: ({ file }: { file: File }) => <div data-testid="hoja">{file.name}</div> }));
vi.mock("@/services/cases-service", () => ({ createCase: vi.fn(async () => ({ id: "c1" })) }));
vi.mock("@/services/documents-service", () => ({ createDocument: vi.fn(async () => ({ id: "d1" })) }));
vi.mock("@/services/directory-service", () => ({
  fetchColleagues: vi.fn(async () => [
    { userId: "laura", name: "Laura Méndez", email: "laura@empresa.com" },
    { userId: "jorge", name: "Jorge Salinas", email: "jorge@empresa.com" },
  ]),
}));
vi.mock("@/services/signature-requests-service", () => ({
  fetchEnvelopeTemplates: vi.fn(async () => []),
  fetchSigningCapabilities: vi.fn(async () => ["DIGITAL", "AUTOGRAFA", "ACCEPT"].map((method) => ({ method, configured: true }))),
  createSignatureRequest: (body: Record<string, unknown>) => createSignatureRequest(body),
  createEnvelopeTemplate: (body: Record<string, unknown>) => createEnvelopeTemplate(body),
}));

const next = () => fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
const heading = (name: string) => screen.findByRole("heading", { name, level: 1 });

async function pick(text: string, name: string) {
  fireEvent.focus(screen.getByLabelText("Nombre"));
  fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: text } });
  fireEvent.mouseDown(await screen.findByText(name));
  await screen.findByRole("button", { name: `Cambiar a ${name}` });
}

async function toSigning() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewSignatureRequestPage />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText("Título"), { target: { value: "Contrato Altavista" } });
  fireEvent.change(screen.getByLabelText("Archivo"), { target: { files: [new File(["%PDF"], "contrato.pdf", { type: "application/pdf" })] } });
  next();
  await heading("¿Quién firma?");
  fireEvent.click(screen.getByRole("button", { name: "Elegir a la persona 1" }));
  await pick("laura", "Laura Méndez");
  fireEvent.click(screen.getByRole("button", { name: "Agregar otra persona" }));
  await pick("jorge", "Jorge Salinas");
  next();
  await heading("¿Cómo firma cada quien?");
}

describe("Enviar a firma", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("scrollTo", vi.fn());
  });

  it("sin título ni PDF no avanza y dice qué falta; un archivo que no es PDF no entra", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NewSignatureRequestPage />
      </QueryClientProvider>,
    );
    next();
    expect(await screen.findByText("Dale un título al documento")).toBeInTheDocument();
    expect(await screen.findByText("Adjunta el PDF que se va a firmar")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Archivo"), { target: { files: [new File(["x"], "foto.png", { type: "image/png" })] } });
    expect(screen.queryByText("foto.png")).toBeNull();
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Contrato" } });
    await waitFor(() => expect(screen.queryByText("Dale un título al documento")).toBeNull());
  });

  it("la verificación y el plazo están guardados hasta que se abren, y viajan en la solicitud", async () => {
    await toSigning();
    const accordion = screen.getByRole("button", { name: /Verificación y plazo/ });
    expect(accordion).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Plazo")).toBeNull();

    fireEvent.click(accordion);
    expect(accordion).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Por correo" }));
    fireEvent.click(screen.getByRole("switch", { name: "Foto de la INE" }));
    fireEvent.change(screen.getByLabelText("Plazo"), { target: { value: "5" } });

    fireEvent.click(screen.getByRole("checkbox", { name: "Autógrafa para Laura Méndez" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Firma digital para Laura Méndez/ }));
    next();
    await heading("¿Todo listo?");
    expect(screen.getByText("Código por correo, Foto de la INE")).toBeInTheDocument();
    expect(screen.getByText("5 días")).toBeInTheDocument();

    // Recién llegado (doble clic en Continuar) no envía.
    fireEvent.click(screen.getByRole("button", { name: "Enviar a firmar" }));
    expect(createSignatureRequest).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 650));
    fireEvent.click(screen.getByRole("button", { name: "Enviar a firmar" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/documents/d1"));
    expect(createSignatureRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: "d1",
        order: "SECUENCIAL",
        otpChannel: "EMAIL",
        requireIdScan: true,
        requirePasskey: false,
        slaHours: 120,
        signers: [
          expect.objectContaining({ email: "laura@empresa.com", role: "FIRMANTE", methods: [["AUTOGRAFA"]] }),
          expect.objectContaining({ email: "jorge@empresa.com", role: "FIRMANTE", methods: [["DIGITAL"]] }),
        ],
      }),
    );
  });

  it("no avanza si alguien se queda sin firmas o si una autógrafa va después de una digital", async () => {
    await toSigning();
    fireEvent.click(screen.getByRole("checkbox", { name: "Firma digital para Jorge Salinas" }));
    expect(screen.getByText("Marca al menos una firma")).toBeInTheDocument();
    next();
    fireEvent.click(screen.getByRole("checkbox", { name: "Autógrafa para Jorge Salinas" }));
    next();
    await Promise.resolve();
    expect(screen.queryByRole("heading", { name: "¿Todo listo?" })).toBeNull();
  });

  it("Enter en el nombre de la plantilla la guarda y no envía el documento", async () => {
    await toSigning();
    next();
    await heading("¿Todo listo?");
    const name = screen.getByLabelText("Guardar plantilla");
    fireEvent.change(name, { target: { value: "Proveedores" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(createEnvelopeTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: "Proveedores" })));
    expect(createSignatureRequest).not.toHaveBeenCalled();
  });
});
