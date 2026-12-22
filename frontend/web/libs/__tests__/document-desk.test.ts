import { describe, expect, it } from "vitest";

import { deskSummary, documentName, mySigner, signerState } from "@/libs/document-desk";
import type { SignatureRequest, Signer } from "@/libs/types";

const signer = (over: Partial<Signer>): Signer => ({ signerId: "x", status: "PENDIENTE", signedAt: null, ...over });
const request = (over: Partial<SignatureRequest>): SignatureRequest => ({ id: "r", documentId: "d", methods: ["ACCEPT"], order: "SECUENCIAL", status: "EN_FIRMA", createdAt: "2026-12-22T00:00:00Z", signers: [], ...over });

describe("documentName", () => {
  it("quita solo la extensión final", () => {
    expect(documentName("Contrato v1.2.PDF")).toBe("Contrato v1.2");
    expect(documentName("Acta")).toBe("Acta");
  });
});

describe("mySigner", () => {
  const signers = [signer({ signerId: "ana", delegatedTo: "luis" }), signer({ signerId: "eva" })];
  it("una firma delegada es del suplente y ya no del original", () => {
    expect(mySigner(signers, "luis")?.signerId).toBe("ana");
    expect(mySigner(signers, "ana")).toBeUndefined();
    expect(mySigner(signers, "eva")?.signerId).toBe("eva");
  });
});

describe("deskSummary", () => {
  const ana = signer({ signerId: "ana", name: "Ana", status: "FIRMADO" });
  const eva = signer({ signerId: "eva", name: "Eva" });
  const leo = signer({ signerId: "leo", name: "Leo" });
  it("dice si te toca, a quién esperas o quién falta", () => {
    const r = request({ signers: [ana, eva, leo] });
    expect(deskSummary(r, eva, null)).toMatch(/^Te toca\./);
    expect(deskSummary(r, leo, eva)).toBe("Te toca cuando termine Eva.");
    expect(deskSummary(r, ana, null)).toBe("Ya firmaste. Faltan Eva y Leo.");
    expect(deskSummary(r, undefined, null)).toBe("Faltan Eva y Leo.");
  });
  it("una solicitud cerrada nunca dice que te toca", () => {
    expect(deskSummary(request({ status: "EXPIRADA", signers: [eva] }), eva, null)).toMatch(/venció/);
    expect(deskSummary(undefined, undefined, null)).toMatch(/no se envía/);
  });
});

describe("signerState", () => {
  const signers = [signer({ status: "FIRMADO" }), signer({}), signer({})];
  it("en secuencia solo le toca al primero pendiente; en paralelo, a todos", () => {
    expect([0, 1, 2].map((i) => signerState(request({ signers }), i))).toEqual(["done", "now", "later"]);
    expect(signerState(request({ signers, order: "PARALELO" }), 2)).toBe("now");
    expect(signerState(request({ signers, status: "RECHAZADA" }), 2)).toBe("closed");
  });
});
