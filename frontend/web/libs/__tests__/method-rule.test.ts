import { describe, expect, it } from "vitest";
import { cleanRule, describeRule, remainingAfterSign, ruleHas, ruleProblem, sequentialConflict, toggleRuleMethod } from "@/libs/method-rule";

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

describe("tabla de firmas del envío", () => {
  it("marca un tipo como firma nueva al final", () => {
    expect(toggleRuleMethod([["DIGITAL"]], "AUTOGRAFA")).toEqual([["DIGITAL"], ["AUTOGRAFA"]]);
    expect(toggleRuleMethod(null, "BIOMETRICA")).toEqual([["BIOMETRICA"]]);
  });
  it("desmarca un tipo aunque esté en una firma con opciones, y quita firmas vacías", () => {
    expect(toggleRuleMethod([["ACCEPT", "AUTOGRAFA"], ["DIGITAL"]], "AUTOGRAFA")).toEqual([["ACCEPT"], ["DIGITAL"]]);
    expect(toggleRuleMethod([["DIGITAL"], ["AUTOGRAFA"]], "DIGITAL")).toEqual([["AUTOGRAFA"]]);
  });
  it("sabe si la regla pide un tipo", () => {
    expect(ruleHas([["ACCEPT", "AUTOGRAFA"]], "AUTOGRAFA")).toBe(true);
    expect(ruleHas([["DIGITAL"]], "AUTOGRAFA")).toBe(false);
    expect(ruleHas(undefined, "DIGITAL")).toBe(false);
  });
});
