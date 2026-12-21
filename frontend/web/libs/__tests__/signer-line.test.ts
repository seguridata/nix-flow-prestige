import { describe, expect, it } from "vitest";
import { signerLine } from "@/libs/signer-line";
import type { Signer } from "@/libs/types";

const s = (signerId: string, status: Signer["status"], name?: string) => ({ signerId, status, name }) as unknown as Signer;

describe("signerLine", () => {
  it("en secuencia solo le toca al primer pendiente", () => {
    const line = signerLine({ order: "SECUENCIAL", signers: [s("a", "FIRMADO", "Laura Ríos"), s("me", "PENDIENTE"), s("c", "PENDIENTE", "Jorge Salas")] } as never, "me");
    expect(line.map((x) => x.state)).toEqual(["done", "now", "later"]);
    expect(line[1]).toMatchObject({ name: "Tú", initials: "TÚ", label: "Te toca", me: true });
    expect(line[0]?.initials).toBe("LR");
  });

  it("en paralelo todos los pendientes firman ahora", () => {
    const line = signerLine({ order: "PARALELO", signers: [s("a", "PENDIENTE", "Ana"), s("b", "PENDIENTE", "Beto")] } as never, "x");
    expect(line.map((x) => x.label)).toEqual(["Ahora", "Ahora"]);
  });

  it("marca a quien rechazó", () => {
    const line = signerLine({ order: "SECUENCIAL", signers: [s("a", "RECHAZADO" as Signer["status"], "Ana")] } as never, null);
    expect(line[0]).toMatchObject({ state: "rejected", label: "No firmó" });
  });
});
