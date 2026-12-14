import { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { MultilateralWarningDialog } from "@/components/signature/multilateral-warning-dialog";
import { ENVELOPE_METHOD_OPTIONS } from "@/libs/envelope-template";
import type { SignatureMethod } from "@/libs/types";
import { useMethodToggle } from "@/libs/use-method-toggle";

/** Lo mismo que cablean Enviar documento, el editor de formatos y Plantillas. */
function Harness({ initial = ["DIGITAL"] as SignatureMethod[] }) {
  const [methods, setMethods] = useState<SignatureMethod[]>(initial);
  const { toggle, warning } = useMethodToggle(methods, setMethods);
  return (
    <>
      {ENVELOPE_METHOD_OPTIONS.map((o) => (
        <button key={o.value} type="button" aria-pressed={methods.includes(o.value)} onClick={() => toggle(o.value)}>
          {o.label}
        </button>
      ))}
      <output data-testid="methods">{methods.join(",")}</output>
      <MultilateralWarningDialog {...warning} />
    </>
  );
}

const methods = () => screen.getByTestId("methods").textContent;

describe("useMethodToggle + MultilateralWarningDialog", () => {
  it("un método normal se agrega sin avisar", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Acepto" }));
    expect(methods()).toBe("DIGITAL,ACCEPT");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("elegir Multilateral muestra el aviso y no cambia la lista todavía", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Firma avanzada" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/certificado propio/i)).toBeInTheDocument();
    expect(methods()).toBe("DIGITAL");
  });

  it("cancelar revierte: la lista queda igual y el aviso se cierra", async () => {
    render(<Harness initial={["DIGITAL", "ACCEPT"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Firma avanzada" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(methods()).toBe("DIGITAL,ACCEPT");
  });

  it("aceptar suma firma avanzada a los métodos compatibles y quita la digital", async () => {
    render(<Harness initial={["DIGITAL", "ACCEPT"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Firma avanzada" }));
    fireEvent.click(screen.getByRole("button", { name: "Sí, usar firma avanzada" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(methods()).toBe("ACCEPT,MULTILATERAL");
  });

  it("estando firma avanzada, un método compatible se suma sin avisar", () => {
    render(<Harness initial={["MULTILATERAL"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Acepto" }));
    expect(methods()).toBe("MULTILATERAL,ACCEPT");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("cerrar el aviso con Escape también revierte", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Firma avanzada" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(methods()).toBe("DIGITAL");
  });
});
