import { describe, expect, it } from "vitest";
import { planSigning } from "@/libs/signing-plan";
import { describeSequence } from "@/libs/method-rule";

describe("planSigning", () => {
  it("biométrica y digital: primero una y luego la otra, nunca juntas", () => {
    const plan = planSigning({ rule: [["BIOMETRICA"], ["DIGITAL"]], completed: [], allowedNow: ["BIOMETRICA", "DIGITAL"] });
    expect(plan.now).toEqual(["BIOMETRICA"]);
    expect(plan.steps.map((s) => s.state)).toEqual(["current", "upcoming"]);
    const after = planSigning({ rule: [["BIOMETRICA"], ["DIGITAL"]], completed: ["BIOMETRICA"], allowedNow: ["DIGITAL"] });
    expect(after.now).toEqual(["DIGITAL"]);
    expect(after.steps.map((s) => s.state)).toEqual(["done", "current"]);
  });

  it("la autógrafa va antes que la firma digital aunque la regla diga otra cosa", () => {
    const plan = planSigning({ rule: [["DIGITAL"], ["AUTOGRAFA"]], allowedNow: ["AUTOGRAFA"] });
    expect(plan.now).toEqual(["AUTOGRAFA"]);
  });

  it("oculta lo que hoy no se puede usar y ordena las opciones de un paso", () => {
    const plan = planSigning({ rule: [["DIGITAL", "ACCEPT", "AUTOGRAFA"]], allowedNow: ["DIGITAL", "ACCEPT"] });
    expect(plan.now).toEqual(["ACCEPT", "DIGITAL"]);
  });

  it("sin regla: una sola firma con los tipos de la solicitud", () => {
    const plan = planSigning({ requestMethods: ["DIGITAL", "ACCEPT"] });
    expect(plan.steps).toHaveLength(1);
    expect(plan.now).toEqual(["ACCEPT", "DIGITAL"]);
  });

  it("un paso sin nada usable no se ofrece", () => {
    const plan = planSigning({ rule: [["SSH"]], configured: new Set(["DIGITAL"]) });
    expect(plan.current).toBeNull();
    expect(plan.now).toEqual([]);
  });
});

describe("describeSequence", () => {
  it("lee la receta en orden", () => {
    expect(describeSequence([["BIOMETRICA"], ["DIGITAL"]])).toBe("Primero Firma biométrica, al final Firma digital");
    expect(describeSequence([["ACCEPT", "AUTOGRAFA"]])).toBe("Acepto o Autógrafa (elige)");
  });
});
