import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { SignMethodDialog } from "@/components/signature/sign-method-dialog";
import type { SignatureMethod } from "@/libs/types";

// El primer render carga signature_pad en frío: con toda la suite en paralelo supera los 5 s por defecto.
vi.setConfig({ testTimeout: 20_000 });

function renderDialog(overrides?: {
  allowedMethods?: SignatureMethod[];
  allowedMethodsNow?: SignatureMethod[];
  onConfirm?: (payload: { method: SignatureMethod; consentAccepted: boolean }) => void;
  isSubmitting?: boolean;
}) {
  const onOpenChange = vi.fn();
  const onConfirm = overrides?.onConfirm ?? vi.fn();
  render(
    <SignMethodDialog
      open
      onOpenChange={onOpenChange}
      allowedMethods={overrides?.allowedMethods ?? ["DIGITAL"]}
      allowedMethodsNow={overrides?.allowedMethodsNow}
      consentText={{ version: "1.1", text: "Acepto firmar." }}
      biometricReady
      onConfirm={onConfirm}
      isSubmitting={overrides?.isSubmitting}
    />,
  );
  return { onOpenChange, onConfirm };
}

describe("SignMethodDialog", () => {
  it("muestra el título cuando está abierto", () => {
    renderDialog();
    expect(screen.getByText("Ceremonia de firma")).toBeInTheDocument();
  });

  it("muestra el lienzo de trazo al elegir Autógrafa", () => {
    renderDialog({ allowedMethods: ["AUTOGRAFA"] });
    expect(screen.getByLabelText("Lienzo para trazar la firma autógrafa")).toBeInTheDocument();
  });

  it("solo muestra los métodos incluidos en allowedMethods", () => {
    renderDialog({ allowedMethods: ["DIGITAL", "AUTOGRAFA"] });

    expect(screen.getByText("Digital")).toBeInTheDocument();
    expect(screen.getByText("Autógrafa")).toBeInTheDocument();
    expect(screen.queryByText("Biométrica")).not.toBeInTheDocument();
  });

  it("el botón de confirmar empieza deshabilitado hasta método y consentimiento", () => {
    renderDialog({ allowedMethods: ["DIGITAL"] });

    const confirmButton = screen.getByRole("button", { name: "Confirmar y firmar" });
    expect(confirmButton).toBeDisabled();

    fireEvent.click(screen.getByText("Digital"));
    expect(confirmButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirmButton).toBeEnabled();
  });

  it("llama a onConfirm con el método seleccionado", () => {
    const { onConfirm } = renderDialog({ allowedMethods: ["DIGITAL", "BIOMETRICA"] });

    fireEvent.click(screen.getByText("Biométrica"));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar y firmar" }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ method: "BIOMETRICA", consentAccepted: true }),
    );
  });

  it("con allowedMethodsNow oculta los métodos visuales y explica por qué", () => {
    renderDialog({ allowedMethods: ["DIGITAL", "AUTOGRAFA", "ACCEPT"], allowedMethodsNow: ["DIGITAL", "ACCEPT"] });

    expect(screen.queryByText("Autógrafa")).not.toBeInTheDocument();
    expect(screen.getByText("Digital")).toBeInTheDocument();
    expect(
      screen.getByText("Este documento ya tiene firma digital: las firmas visibles ya no se pueden agregar."),
    ).toBeInTheDocument();
  });

  it("sin allowedMethodsNow mantiene todos los métodos y no muestra el aviso", () => {
    renderDialog({ allowedMethods: ["DIGITAL", "AUTOGRAFA"] });

    expect(screen.getByText("Autógrafa")).toBeInTheDocument();
    expect(screen.queryByText(/ya tiene firma digital/)).not.toBeInTheDocument();
  });
});

describe("SignMethodDialog — MULTILATERAL", () => {
  const CERT = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
  const KEY = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nS0VZ\n-----END ENCRYPTED PRIVATE KEY-----\n";
  const PLAIN_KEY = "-----BEGIN PRIVATE KEY-----\nS0VZ\n-----END PRIVATE KEY-----\n";

  function renderMultilateral(onConfirm = vi.fn()) {
    const props = {
      onOpenChange: vi.fn(),
      allowedMethods: ["MULTILATERAL"] as SignatureMethod[],
      consentText: { version: "1.1", text: "Acepto firmar." },
      biometricReady: true,
      onConfirm,
    };
    const view = render(<SignMethodDialog open {...props} />);
    return { ...view, props, onConfirm, reopen: (open: boolean) => view.rerender(<SignMethodDialog open={open} {...props} />) };
  }

  const load = (label: RegExp, text: string, name: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { files: [new File([text], name)] } });

  it("al elegir Multilateral muestra certificado, llave y contraseña", () => {
    renderMultilateral();
    expect(screen.getByLabelText(/Certificado/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Llave privada/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Contraseña/)).toBeInTheDocument();
  });

  it("Confirmar sigue deshabilitado hasta tener certificado, llave, contraseña y consentimiento", async () => {
    renderMultilateral();
    const confirm = screen.getByRole("button", { name: "Confirmar y firmar" });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirm).toBeDisabled();

    load(/Certificado/, CERT, "c.pem");
    await screen.findByText("c.pem");
    expect(confirm).toBeDisabled();

    load(/Llave privada/, KEY, "k.pem");
    await screen.findByText("k.pem");
    expect(confirm).toBeDisabled(); // llave cifrada sin contraseña

    fireEvent.change(screen.getByLabelText(/Contraseña/), { target: { value: "clave" } });
    expect(confirm).toBeEnabled();
  });

  it("una llave sin cifrar no exige contraseña", async () => {
    renderMultilateral();
    fireEvent.click(screen.getByRole("checkbox"));
    load(/Certificado/, CERT, "c.pem");
    await screen.findByText("c.pem");
    load(/Llave privada/, PLAIN_KEY, "k.pem");
    await screen.findByText("k.pem");
    expect(screen.getByRole("button", { name: "Confirmar y firmar" })).toBeEnabled();
  });

  it("entrega el material al confirmar y lo limpia del diálogo", async () => {
    const { onConfirm } = renderMultilateral();
    fireEvent.click(screen.getByRole("checkbox"));
    load(/Certificado/, CERT, "c.pem");
    await screen.findByText("c.pem");
    load(/Llave privada/, KEY, "k.pem");
    await screen.findByText("k.pem");
    fireEvent.change(screen.getByLabelText(/Contraseña/), { target: { value: "clave" } });

    fireEvent.click(screen.getByRole("button", { name: "Confirmar y firmar" }));

    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "MULTILATERAL",
        consentAccepted: true,
        multilateral: { certificatePem: CERT, privateKeyPem: KEY, password: "clave" },
      }),
    );
    expect(screen.getByLabelText(/Contraseña/)).toHaveValue("");
    expect(screen.queryByText("c.pem")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmar y firmar" })).toBeDisabled();
  });

  it("limpia el material al cerrar y volver a abrir el diálogo", async () => {
    const { reopen } = renderMultilateral();
    load(/Certificado/, CERT, "c.pem");
    await screen.findByText("c.pem");
    fireEvent.change(screen.getByLabelText(/Contraseña/), { target: { value: "clave" } });

    reopen(false);
    reopen(true);

    expect(screen.getByLabelText(/Contraseña/)).toHaveValue("");
    expect(screen.queryByText("c.pem")).not.toBeInTheDocument();
  });

  it("los demás métodos no muestran los campos ni mandan material", () => {
    renderDialog({ allowedMethods: ["DIGITAL"] });
    expect(screen.queryByLabelText(/Llave privada/)).not.toBeInTheDocument();
  });
});
