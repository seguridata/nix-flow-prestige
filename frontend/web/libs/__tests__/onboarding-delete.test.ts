import { describe, expect, it } from "vitest";

import { canDeleteOnboarding } from "@/components/onboarding/edit-onboarding-dialog";

describe("canDeleteOnboarding", () => {
  it("un alta que nunca se habilitó se puede eliminar", () => {
    expect(canDeleteOnboarding({ status: "EN_REVISION" }, ["rh"])).toBe(true);
  });

  it("una habilitada, o que lo estuvo, solo la elimina un admin en modo de prueba", () => {
    for (const row of [{ status: "HABILITADO" }, { status: "RECHAZADO", enabledSignerId: "juan@x.mx" }]) {
      expect(canDeleteOnboarding(row, ["admin"])).toBe(false);
      expect(canDeleteOnboarding({ ...row, enabledDeleteAllowed: true }, ["rh"])).toBe(false);
      expect(canDeleteOnboarding({ ...row, enabledDeleteAllowed: true }, ["admin"])).toBe(true);
    }
  });
});
