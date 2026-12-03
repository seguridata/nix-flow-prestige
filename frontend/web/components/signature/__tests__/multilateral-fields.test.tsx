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

  it("un archivo que no es PEM muestra el error y no cambia el material", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Certificado/), { target: { files: [file("0\u0082binario", "c.cer")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/PEM/);
    expect(onChange).not.toHaveBeenCalled();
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
