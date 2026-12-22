import { describe, expect, it } from "vitest";

import { initials, queueTag, splitFullName, type OnboardingCaseView } from "@/libs/onboarding-flow";

const base: OnboardingCaseView = {
  id: "o1",
  kind: "EMPLEADO",
  status: "DATOS",
  fullName: "Lucía Garza Treviño",
  email: "lucia@correo.mx",
  ineVerified: false,
  hasIneFront: true,
  hasIneBack: true,
  hasSelfie: true,
  livenessOk: false,
  faceMatchOk: false,
  biometricConsentAt: "2026-12-20T10:00:00Z",
  createdAt: "2026-12-20T10:00:00Z",
};

describe("queueTag", () => {
  it("dice qué falta o quién decide", () => {
    expect(queueTag({ ...base, biometricConsentAt: null })).toEqual({
      label: "Sin consentimiento",
      tone: "neutral",
    });
    expect(queueTag({ ...base, hasIneBack: false }).label).toBe("Falta INE");
    expect(queueTag({ ...base, hasSelfie: false }).label).toBe("Falta prueba de vida");
    expect(queueTag(base)).toEqual({ label: "Por revisar", tone: "dark" });
    expect(queueTag({ ...base, reviewBlock: "REQUESTER" }).label).toBe("Revisa otra persona");
    expect(queueTag({ ...base, status: "CORRECCION", correctionItems: ["SELFIE"] }).label).toBe("Por corregir");
    expect(queueTag({ ...base, status: "HABILITADO" }).tone).toBe("good");
    expect(queueTag({ ...base, status: "RECHAZADO" }).tone).toBe("bad");
  });
});

describe("initials", () => {
  it("toma el nombre y el primer apellido", () => {
    expect(initials("Lucía Garza Treviño")).toBe("LG");
    expect(initials("María José Pérez López")).toBe("MP");
    expect(initials("Olga Ruiz")).toBe("OR");
    expect(initials("  ")).toBe("?");
  });
});

describe("splitFullName", () => {
  it("con tres palabras o más, las dos últimas son apellidos", () => {
    expect(splitFullName("María José Pérez López")).toEqual({
      givenNames: "María José",
      lastName: "Pérez",
      secondLastName: "López",
    });
    expect(splitFullName("Olga Ruiz")).toEqual({
      givenNames: "Olga",
      lastName: "Ruiz",
      secondLastName: "",
    });
    expect(splitFullName("Olga")).toEqual({
      givenNames: "Olga",
      lastName: "",
      secondLastName: "",
    });
  });
});
