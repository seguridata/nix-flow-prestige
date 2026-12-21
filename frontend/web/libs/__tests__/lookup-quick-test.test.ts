import { describe, expect, it } from "vitest";
import { answerColumn, buildQuickQuery, quickFields } from "@/libs/lookup-quick-test";
import type { LookupColumn } from "@/libs/lookup";

const cols: LookupColumn[] = [
  { key: "area", label: "Área", type: "select", options: ["Compras", "TI"] },
  { key: "min", label: "Monto desde", type: "number" },
  { key: "max", label: "Monto hasta", type: "number" },
  { key: "resp", label: "Responde", type: "text" },
  { key: "correo", label: "Correo", type: "text" },
];

describe("prueba rápida de la hoja viva", () => {
  it("junta las columnas de rango en un solo campo", () => {
    const f = quickFields(cols);
    expect(f.map((x) => x.label)).toEqual(["Área", "Monto", "Responde"]);
    expect(f[1]!.conditions).toEqual([
      { column: "min", op: "gte" },
      { column: "max", op: "lte" },
    ]);
  });

  it("arma la consulta solo con lo que tiene valor y limpia los montos", () => {
    const f = quickFields(cols, 2);
    const q = buildQuickQuery("resp", f, { area: "Compras", "range:monto": "$72,400" });
    expect(q?.match).toEqual([
      { column: "area", op: "eq", source: { value: "Compras" }, emptyMatchesAny: true },
      { column: "min", op: "gte", source: { value: 72400 }, emptyMatchesAny: true },
      { column: "max", op: "lte", source: { value: 72400 }, emptyMatchesAny: true },
    ]);
    expect(buildQuickQuery("resp", f, {})).toBeNull();
  });

  it("elige la columna que dice quién responde", () => {
    expect(answerColumn(cols, ["area", "min", "max"])?.key).toBe("resp");
  });
});
