import { describe, expect, it } from "vitest";

import { ENVELOPE_METHOD_OPTIONS } from "@/libs/envelope-template";
import { MULTILATERAL_WARNING, toggleMethod } from "@/libs/multilateral-methods";
import type { SignatureMethod } from "@/libs/types";

describe("toggleMethod", () => {
  it("agregar un método normal conserva los anteriores", () => {
    expect(toggleMethod(["DIGITAL"], "ACCEPT", false)).toEqual({ methods: ["DIGITAL", "ACCEPT"], needsConfirmation: false });
  });

  it("quitar un método seleccionado lo deselecciona", () => {
    expect(toggleMethod(["DIGITAL", "ACCEPT"], "DIGITAL", false)).toEqual({ methods: ["ACCEPT"], needsConfirmation: false });
  });

  it("elegir MULTILATERAL sin confirmar pide confirmación y no cambia la lista", () => {
    const current: SignatureMethod[] = ["DIGITAL", "ACCEPT"];
    expect(toggleMethod(current, "MULTILATERAL", false)).toEqual({ methods: current, needsConfirmation: true });
  });

  it("MULTILATERAL confirmada se suma a los métodos compatibles y quita los PAdES", () => {
    expect(toggleMethod(["DIGITAL", "ACCEPT"], "MULTILATERAL", true)).toEqual({ methods: ["ACCEPT", "MULTILATERAL"], needsConfirmation: false });
    expect(toggleMethod(["AUTOGRAFA", "CERTIFICADO_UNICO", "PASSKEY"], "MULTILATERAL", true)).toEqual({
      methods: ["AUTOGRAFA", "PASSKEY", "MULTILATERAL"],
      needsConfirmation: false,
    });
  });

  it("con MULTILATERAL elegida, un método compatible se suma y uno PAdES la reemplaza", () => {
    expect(toggleMethod(["MULTILATERAL"], "ACCEPT", false)).toEqual({ methods: ["MULTILATERAL", "ACCEPT"], needsConfirmation: false });
    expect(toggleMethod(["MULTILATERAL", "ACCEPT"], "DIGITAL", false)).toEqual({ methods: ["ACCEPT", "DIGITAL"], needsConfirmation: false });
  });

  it("deseleccionar MULTILATERAL no pide confirmación", () => {
    expect(toggleMethod(["MULTILATERAL"], "MULTILATERAL", false)).toEqual({ methods: [], needsConfirmation: false });
  });

  it("cancelar la confirmación conserva la lista anterior (no se llama a toggleMethod con confirmada)", () => {
    const current: SignatureMethod[] = ["DIGITAL"];
    const first = toggleMethod(current, "MULTILATERAL", false);
    expect(first.needsConfirmation).toBe(true);
    expect(first.methods).toBe(current);
  });

  it("MULTILATERAL va al final de las opciones y nunca es la primera", () => {
    const values = ENVELOPE_METHOD_OPTIONS.map((o) => o.value);
    expect(values).toContain("MULTILATERAL");
    expect(values[0]).not.toBe("MULTILATERAL");
    expect(values[values.length - 1]).toBe("MULTILATERAL");
  });

  it("el aviso explica la implicación", () => {
    expect(MULTILATERAL_WARNING.title).toMatch(/firma avanzada/i);
    expect(MULTILATERAL_WARNING.body).toMatch(/certificado propio/i);
    expect(MULTILATERAL_WARNING.body).toMatch(/firma digital/i);
    expect(MULTILATERAL_WARNING.body).toMatch(/autógrafas deben estamparse antes/i);
  });
});
