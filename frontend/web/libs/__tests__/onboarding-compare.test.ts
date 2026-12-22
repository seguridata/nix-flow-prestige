import { describe, expect, it } from "vitest";

import { compareWithIne, faceVerdict, reviewQueue, waitingSince } from "@/libs/onboarding-compare";
import type { OnboardingCaseView } from "@/libs/onboarding-flow";

const row = (over: Partial<OnboardingCaseView> = {}): OnboardingCaseView => ({
  id: "o1",
  kind: "EMPLEADO",
  status: "EN_REVISION",
  fullName: "José Peña Ruiz",
  email: "a@b.mx",
  curp: "PERJ900412HDFXZS09",
  ineVerified: false,
  hasIneFront: true,
  hasIneBack: true,
  hasSelfie: true,
  livenessOk: true,
  faceMatchOk: true,
  createdAt: "2026-12-20T10:00:00Z",
  ...over,
});
const TODAY = new Date("2026-12-22T12:00:00Z");
const states = (r: OnboardingCaseView, fields: object | null) => compareWithIne(r, fields ? { fields } : null, TODAY).map((c) => c.state);

describe("compareWithIne", () => {
  it("coincide aunque la INE empiece por los apellidos y vaya sin acentos", () => {
    expect(states(row(), { nombre: "PENA RUIZ JOSE", curp: "PERJ900412HDFXZS09", vigencia: "2031" })).toEqual(["match", "match", "match"]);
  });
  it("prefiere el nombre del MRZ", () => {
    const [name] = compareWithIne(row(), { fields: { nombre: "R4NS", mrz: ["IDMEX123<<", "900412H31", "PENA<RUIZ<<JOSE<<<<<"] } }, TODAY);
    expect(name).toMatchObject({ read: "PENA RUIZ JOSE", state: "match" });
  });
  it("lo que no se leyó nunca se da por bueno", () => {
    expect(states(row(), null)).toEqual(["unread", "unread", "unread"]);
    expect(states(row(), {})).toEqual(["unread", "unread", "unread"]);
  });
  it("diferencias, CURP sin declarar y vencida", () => {
    expect(states(row(), { nombre: "PENA RUIZ JUAN", curp: "XXXX900412HDFXZS09", vigencia: "2025" })).toEqual(["differs", "differs", "differs"]);
    expect(states(row({ curp: null }), { curp: "PERJ900412HDFXZS09" })[1]).toBe("missing");
  });
});

describe("faceVerdict", () => {
  it("sin motor no muestra número", () => {
    expect(faceVerdict(row({ biometricEngine: "noop", faceMatchScore: 0.9 })).score).toBeNull();
  });
  it("si no pasó, lo dice", () => {
    expect(faceVerdict(row({ biometricEngine: "local", faceMatchOk: false, faceMatchScore: 0.31 }))).toMatchObject({ score: 31, ok: false });
    expect(faceVerdict(row({ biometricEngine: "local", livenessOk: false, faceMatchScore: 0.9 })).ok).toBe(false);
  });
});

describe("reviewQueue y waitingSince", () => {
  it("primero lo que puedo decidir, y quien más ha esperado", () => {
    const rows = [
      row({ id: "nueva", submittedAt: "2026-12-22T09:00:00Z" }),
      row({ id: "mia", submittedAt: "2026-12-01T09:00:00Z", reviewBlock: "REQUESTER" }),
      row({ id: "vieja", submittedAt: "2026-12-20T09:00:00Z" }),
      row({ id: "cerrada", status: "HABILITADO" }),
    ];
    expect(reviewQueue(rows, (r) => r.status === "EN_REVISION").map((r) => r.id)).toEqual(["vieja", "nueva", "mia"]);
  });
  it("dice desde cuándo", () => {
    const now = new Date(2026, 11, 22, 13, 0);
    expect(waitingSince(new Date(2026, 11, 22, 9, 12).toISOString(), now)).toContain("hoy, 9:12");
    expect(waitingSince(new Date(2026, 11, 21, 23, 0).toISOString(), now)).toBe("Espera desde ayer");
    expect(waitingSince(new Date(2026, 11, 18, 9, 0).toISOString(), now)).toContain("18 dic");
  });
});
