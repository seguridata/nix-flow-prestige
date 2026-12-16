import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { MultilateralFields } from "@/components/signature/multilateral-fields";
import { EMPTY_MATERIAL, type MultilateralMaterial } from "@/libs/multilateral-material";

const CERT = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
const KEY = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nS0VZ\n-----END ENCRYPTED PRIVATE KEY-----\n";
const file = (text: string, name: string) => new File([text], name);

function Harness({ onChange = vi.fn() }: { onChange?: (m: MultilateralMaterial) => void }) {
  const [material, setMaterial] = useState<MultilateralMaterial>(EMPTY_MATERIAL);
  return (
    <MultilateralFields
      value={material}
      onChange={(next) => {
        setMaterial(next);
        onChange(next);
      }}
    />
  );
}

describe("MultilateralFields", () => {
  it("lee el certificado PEM y lo entrega con onChange", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Certificado/), { target: { files: [file(CERT, "mi.cer.pem")] } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ certificatePem: CERT })));
    expect(await screen.findByText("mi.cer.pem")).toBeInTheDocument();
  });

  it("lee la llave PEM y conserva el certificado ya cargado", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Certificado/), { target: { files: [file(CERT, "c.pem")] } });
    await screen.findByText("c.pem");
    fireEvent.change(screen.getByLabelText(/Llave privada/), { target: { files: [file(KEY, "k.pem")] } });
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ certificatePem: CERT, privateKeyPem: KEY })),
    );
  });

  it("un archivo que no es certificado muestra el error y no cambia el material", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Certificado/), { target: { files: [file("0\u0082binario", "c.cer")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/\.cer/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("acepta el .cer y el .key en DER como los da el SAT", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    // Basta la estructura DER: SEQUENCE { SEQUENCE, SEQUENCE, BIT STRING } para el certificado y
    // SEQUENCE { SEQUENCE, OCTET STRING } para la llave PKCS#8 cifrada. La validación criptográfica la hace el firmante.
    const cer = new File([new Uint8Array([0x30, 0x06, 0x30, 0x00, 0x30, 0x00, 0x03, 0x00])], "e.firma.cer");
    const key = new File([new Uint8Array([0x30, 0x04, 0x30, 0x00, 0x04, 0x00])], "e.firma.key");
    fireEvent.change(screen.getByLabelText(/Certificado/), { target: { files: [cer] } });
    await screen.findByText("e.firma.cer");
    fireEvent.change(screen.getByLabelText(/Llave privada/), { target: { files: [key] } });
    await screen.findByText("e.firma.key");
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          certificatePem: expect.stringContaining("BEGIN CERTIFICATE"),
          privateKeyPem: expect.stringContaining("BEGIN ENCRYPTED PRIVATE KEY"),
        }),
      ),
    );
    expect(screen.getByLabelText(/Contraseña/)).toBeRequired();
  });

  it("la contraseña es de tipo password y no se autocompleta", () => {
    render(<Harness />);
    const password = screen.getByLabelText(/Contraseña/);
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "off");
  });

  it("escribir la contraseña la entrega con onChange", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Contraseña/), { target: { value: "clave" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ password: "clave" }));
  });

  it("pide la contraseña como obligatoria cuando la llave cargada está cifrada", async () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText(/Llave privada/), { target: { files: [file(KEY, "k.pem")] } });
    await screen.findByText("k.pem");
    expect(screen.getByLabelText(/Contraseña/)).toBeRequired();
  });
});
