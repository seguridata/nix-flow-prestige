import { describe, expect, it } from "vitest";
import { cleanRule, describeRule, remainingAfterSign, ruleProblem, sequentialConflict } from "@/libs/method-rule";

describe("reglas Y/O en la web (ADR-009)", () => {
  it("describe la regla en español", () => {
    expect(describeRule(null)).toBe("Cualquiera de los métodos autorizados");
    expect(describeRule([["DIGITAL"], ["ACCEPT", "AUTOGRAFA"]])).toBe("Digital y (Acepto o Autógrafa)");
    expect(describeRule([["DIGITAL", "ACCEPT"]])).toBe("Digital o Acepto");
  });

  it("limpia pasos vacíos y métodos ya no autorizados", () => {
    expect(cleanRule([["DIGITAL", "PASSKEY"], []], ["DIGITAL"])).toEqual([["DIGITAL"]]);
    expect(cleanRule([[]], ["DIGITAL"])).toBeNull();
  });

  it("detecta reglas inválidas y el choque autógrafa-después-de-digital en secuencial", () => {
    expect(ruleProblem([["DIGITAL"], ["DIGITAL"]])).toMatch(/dos pasos/);
    expect(ruleProblem([["MULTILATERAL", "DIGITAL"]])).toMatch(/firma avanzada/);
    expect(ruleProblem([["DIGITAL"], ["ACCEPT"]])).toBeNull();
    expect(sequentialConflict([[["DIGITAL"]], [["AUTOGRAFA"]]])).toBe(1);
    expect(sequentialConflict([[["AUTOGRAFA"]], [["DIGITAL"]]])).toBeNull();
  });

  it("lee los pasos que faltan de la respuesta de firmar", () => {
    expect(remainingAfterSign({ pendingSteps: [["DIGITAL"]] })).toEqual([["DIGITAL"]]);
    expect(remainingAfterSign({ status: "FIRMADO" })).toEqual([]);
    expect(remainingAfterSign(undefined)).toEqual([]);
  });
});
