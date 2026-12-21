import { describe, expect, it } from "vitest";
import type { Flow, FlowStep } from "@/libs/flow";
import { appliesTo, otherConditions, pathBreaks, pathDimension, shortOption, withAppliesTo } from "@/libs/flow-paths";

const TIPOS = ["Bienes y servicios", "Costo de venta directo (Entrust)", "Gastos de oficina, seguros y comunicación", "Marketing", "Viaje"];
const soloSi = (...t: string[]) => TIPOS.filter((x) => !t.includes(x)).map((value) => ({ variable: "tipoGasto", op: "!=" as const, value }));
const step = (id: string, when?: FlowStep["when"]): FlowStep => ({ id, label: id, role: "REVISOR", who: { type: "initiator" }, ...(when ? { when } : {}) });
const flow: Flow = {
  order: "SECUENCIAL",
  slaHours: 72,
  variables: [
    { key: "area", label: "Área", type: "select", required: true, options: ["A", "B", "C", "D", "E", "F", "G", "H"] },
    { key: "tipoGasto", label: "Tipo de gasto", type: "select", required: true, options: TIPOS },
    { key: "monto", label: "Monto", type: "number", required: true },
  ],
  steps: [step("T01"), step("T09", soloSi(TIPOS[0]!, TIPOS[1]!)), step("T10", [...soloSi("Viaje"), { variable: "monto", op: ">", value: 5000 }]), step("T16")],
};

describe("tabla de caminos", () => {
  it("elige la lista corta que más usan las condiciones", () => {
    expect(pathDimension(flow)?.key).toBe("tipoGasto");
  });
  it("lee «es distinto de» como los casos que sí aplican", () => {
    const dim = pathDimension(flow)!;
    expect(appliesTo(flow.steps[0]!, dim)).toEqual(TIPOS);
    expect(appliesTo(flow.steps[1]!, dim)).toEqual([TIPOS[0], TIPOS[1]]);
    expect(appliesTo(flow.steps[2]!, dim)).toEqual(["Viaje"]);
    expect(otherConditions(flow.steps[2]!, dim)).toEqual([{ variable: "monto", op: ">", value: 5000 }]);
  });
  it("reescribe las condiciones sin tocar las demás", () => {
    const dim = pathDimension(flow)!;
    const one = withAppliesTo(flow.steps[2]!, dim, ["Marketing"]);
    expect(one.when).toEqual([{ variable: "tipoGasto", op: "==", value: "Marketing" }, { variable: "monto", op: ">", value: 5000 }]);
    const two = withAppliesTo(flow.steps[0]!, dim, ["Marketing", "Viaje"]);
    expect(appliesTo(two, dim)).toEqual(["Marketing", "Viaje"]);
    const all = withAppliesTo(flow.steps[1]!, dim, TIPOS);
    expect(all.when).toBeUndefined();
    expect(withAppliesTo(flow.steps[1]!, dim, [])).toBe(flow.steps[1]);
  });
  it("marca dónde se separan y se juntan los caminos", () => {
    const b = pathBreaks(flow, pathDimension(flow));
    expect(b.get("T09")).toBe("split");
    expect(b.get("T16")).toBe("join");
    expect(b.has("T10")).toBe(false);
  });
  it("acorta los encabezados", () => {
    expect(TIPOS.map(shortOption)).toEqual(["Bienes", "Entrust", "Oficina", "Marketing", "Viaje"]);
  });
});
