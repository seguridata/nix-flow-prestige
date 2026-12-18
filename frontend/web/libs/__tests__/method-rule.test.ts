import { describe, expect, it } from "vitest";
import { cleanRule, describeRule, remainingAfterSign, ruleProblem, sequentialConflict } from "@/libs/method-rule";

describe("reglas Y/O en la web (ADR-009)", () => {
  it("describe la regla en español", () => {
    expect(describeRule(null)).toBe("Cualquiera de los tipos de firma autorizados");
    expect(describeRule([["DIGITAL"], ["ACCEPT", "AUTOGRAFA"]])).toBe("Firma digital y (Acepto o Autógrafa)");
    expect(describeRule([["DIGITAL", "ACCEPT"]])).toBe("Firma digital o Acepto");
  });

  it("limpia pasos vacíos y métodos ya no autorizados", () => {
    expect(cleanRule([["DIGITAL", "PASSKEY"], []], ["DIGITAL"])).toEqual([["DIGITAL"]]);
    expect(cleanRule([[]], ["DIGITAL"])).toBeNull();
  });

  it("detecta reglas inválidas y el choque autógrafa-después-de-digital en secuencial", () => {
    expect(ruleProblem([["DIGITAL"], ["DIGITAL"]])).toMatch(/repetirse en dos firmas/);
    expect(ruleProblem([["MULTILATERAL", "DIGITAL"]])).toMatch(/firma avanzada/);
    expect(ruleProblem([["DIGITAL"], ["ACCEPT"]])).toBeNull();
    expect(sequentialConflict([[["DIGITAL"]], [["AUTOGRAFA"]]])).toBe(1);
    expect(sequentialConflict([[["AUTOGRAFA"]], [["DIGITAL"]]])).toBeNull();
  });

  it("la firma avanzada se combina en la regla salvo con PAdES, y tras ella ya no se estampa en secuencial", () => {
    expect(ruleProblem([["MULTILATERAL", "ACCEPT"]])).toBeNull();
    expect(ruleProblem([["AUTOGRAFA"], ["MULTILATERAL"]])).toBeNull();
    expect(ruleProblem([["MULTILATERAL"], ["CERTIFICADO_UNICO"]])).toMatch(/certificado de un solo uso/);
    expect(sequentialConflict([[["MULTILATERAL"]], [["AUTOGRAFA"]]])).toBe(1);
    expect(sequentialConflict([[["AUTOGRAFA"]], [["MULTILATERAL"]]])).toBeNull();
    expect(sequentialConflict([[["MULTILATERAL", "ACCEPT"]], [["AUTOGRAFA"]]])).toBeNull();
  });

  it("lee los pasos que faltan de la respuesta de firmar", () => {
    expect(remainingAfterSign({ pendingSteps: [["DIGITAL"]] })).toEqual([["DIGITAL"]]);
    expect(remainingAfterSign({ status: "FIRMADO" })).toEqual([]);
    expect(remainingAfterSign(undefined)).toEqual([]);
  });
});
