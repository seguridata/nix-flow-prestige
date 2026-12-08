import { describe, expect, it } from "vitest";
import { applyEnvelopeTemplate, describeSla, draftToTemplateBody, partsToSla, slaToParts, type EnvelopeTemplate } from "@/libs/envelope-template";

const template: EnvelopeTemplate = {
  id: "t1",
  tenantId: "seguridata",
  name: "Contrato estándar",
  order: "PARALELO",
  otpChannel: "EMAIL",
  requireIdScan: true,
  allowedMethods: ["DIGITAL", "ACCEPT"],
  requirePasskey: true,
  slaHours: 48,
  createdAt: "2026-10-05T00:00:00.000Z",
};

describe("applyEnvelopeTemplate", () => {
  it("copia métodos, orden, código, INE, passkey y sla sin mutar la plantilla", () => {
    const draft = applyEnvelopeTemplate(template);
    draft.methods.push("AUTOGRAFA");
    expect(template.allowedMethods).toEqual(["DIGITAL", "ACCEPT"]);
    expect(draft).toMatchObject({
      sequential: false,
      otpChannel: "EMAIL",
      requireIdScan: true,
      requirePasskey: true,
      slaHours: 48,
    });
    expect(draft.methods).toEqual(["DIGITAL", "ACCEPT", "AUTOGRAFA"]);
  });

  it("un orden SECUENCIAL queda como sequential", () => {
    expect(applyEnvelopeTemplate({ ...template, order: "SECUENCIAL" }).sequential).toBe(true);
  });
});

describe("draftToTemplateBody", () => {
  it("recorta el nombre y traduce el orden", () => {
    expect(
      draftToTemplateBody("  Nómina  ", {
        methods: ["ACCEPT"],
        sequential: true,
        otpChannel: "NONE",
        requireIdScan: false,
        requirePasskey: false,
        slaHours: 72,
      }),
    ).toEqual({
      name: "Nómina",
      order: "SECUENCIAL",
      otpChannel: "NONE",
        requireIdScan: false,
      allowedMethods: ["ACCEPT"],
      requirePasskey: false,
      slaHours: 72,
    });
  });
});

describe("plazo en horas o días", () => {
  it("expresa en días los múltiplos de 24 h y en horas lo demás", () => {
    expect(slaToParts(72)).toEqual({ value: 3, unit: "days" });
    expect(slaToParts(36)).toEqual({ value: 36, unit: "hours" });
    expect(slaToParts(12)).toEqual({ value: 12, unit: "hours" });
  });

  it("convierte días a horas y respeta el tope de 365 días", () => {
    expect(partsToSla(5, "days")).toBe(120);
    expect(partsToSla(8, "hours")).toBe(8);
    expect(partsToSla(400, "days")).toBe(8760);
    expect(partsToSla(0, "hours")).toBe(1);
  });

  it("describe el plazo en español", () => {
    expect(describeSla(24)).toBe("1 día");
    expect(describeSla(240)).toBe("10 días");
    expect(describeSla(1)).toBe("1 hora");
    expect(describeSla(30)).toBe("30 horas");
  });
});
