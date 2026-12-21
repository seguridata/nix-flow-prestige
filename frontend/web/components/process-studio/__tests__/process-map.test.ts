import { describe, expect, it } from "vitest";

import { layoutFlow } from "@/components/process-studio/process-map";
import type { Flow } from "@/libs/flow";

const base: Flow = {
  variables: [{ key: "monto", label: "Monto", type: "number", required: true }],
  steps: [
    {
      id: "jefe",
      label: "Jefe directo",
      role: "REVISOR",
      who: { type: "ask", prompt: "¿Quién?" },
    },
    {
      id: "dir",
      label: "Dirección",
      role: "FIRMANTE",
      who: { type: "ask", prompt: "¿Quién?" },
      when: [{ variable: "monto", op: ">", value: 50000 }],
    },
    {
      id: "fin",
      label: "Finanzas",
      role: "REVISOR",
      who: { type: "ask", prompt: "¿Quién?" },
    },
  ],
  order: "SECUENCIAL",
  slaHours: 72,
};

describe("layoutFlow", () => {
  it("baja los pasos con condición a un ramal y deja que el camino los salte", () => {
    const { nodes, edges } = layoutFlow(base);
    const dir = nodes.find((n) => n.id === "dir")!;
    const jefe = nodes.find((n) => n.id === "jefe")!;
    expect(dir.y).toBeGreaterThan(jefe.y);
    expect(dir.when).toContain("Monto");
    expect(edges).toContainEqual({
      from: "jefe",
      to: "fin",
      conditional: false,
    });
    expect(edges).toContainEqual({
      from: "jefe",
      to: "dir",
      conditional: true,
    });
    expect(edges).toContainEqual({
      from: "dir",
      to: "fin",
      conditional: false,
    });
  });

  it("en paralelo pone todos los pasos en una columna entre inicio y fin", () => {
    const { nodes, edges } = layoutFlow({ ...base, order: "PARALELO" });
    const xs = new Set(nodes.filter((n) => n.kind === "step").map((n) => n.x));
    expect(xs.size).toBe(1);
    expect(edges.filter((e) => e.from === "__inicio")).toHaveLength(3);
  });

  it("sin flujo solo dibuja inicio y fin", () => {
    expect(layoutFlow(null).nodes.map((n) => n.kind)).toEqual(["start", "end"]);
  });
});
