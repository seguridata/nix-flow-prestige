import { describe, expect, it } from "vitest";
import { buildFlowCards, faceFor, formatsLabel, mostUsedKey } from "@/libs/flow-cards";
import type { FlowDefinition, FormatSummary } from "@/services/formats-service";

const flow = { variables: [], steps: [], order: "SECUENCIAL" as const, slaHours: 72 };
const def = (key: string, version: number, published: boolean, tenantId = "t1"): FlowDefinition =>
  ({ id: `${key}-${version}`, tenantId, key, name: key, description: null, version, published, publishedAt: null, flow, bpmnXml: "", updatedAt: "" });

describe("flow cards", () => {
  it("agrupa versiones, detecta cambios sin publicar y cuenta formatos", () => {
    const rows = buildFlowCards(
      [def("b", 1, true), def("b", 2, false), def("a", 1, true)],
      [{ flowKey: "b" }, { flowKey: "b" }, { flowKey: "a" }, { flowKey: null }] as FormatSummary[],
      "t1",
    );
    expect(rows.map((r) => r.key)).toEqual(["a", "b"]);
    expect(rows[1]).toMatchObject({ pending: true, formats: 2 });
    expect(rows[1]!.latest.version).toBe(2);
    expect(mostUsedKey(rows)).toBe("b");
  });

  it("no destaca nada si ningún publicado tiene formatos", () => {
    expect(mostUsedKey(buildFlowCards([def("a", 1, false)], [], "t1"))).toBeNull();
  });

  it("pone cara a cada tipo de responsable", () => {
    expect(faceFor({ type: "fixed", signerId: "1", name: "Laura Méndez" }).initials).toBe("LM");
    expect(faceFor({ type: "fixed", signerId: "1", email: "jsalinas@altavista.mx" }).initials).toBe("JS");
    expect(faceFor({ type: "initiator" }).tone).toBe("initiator");
    expect(faceFor({ type: "ask", prompt: "Elige" }).initials).toBe("?");
  });

  it("dice cuántos formatos lo usan", () => {
    expect(formatsLabel(0)).toBe("Aún no lo usa ningún formato");
    expect(formatsLabel(1)).toBe("Lo usa 1 formato");
    expect(formatsLabel(4)).toBe("Lo usan 4 formatos");
  });
});
