import { describe, expect, it } from "vitest";
import { criterionValue, rangeValue, removeCriterion, setCriterion, tokenize, weekValue } from "@/services/search-service";

describe("search-service: edición del texto de búsqueda", () => {
  it("tokenize respeta comillas", () => {
    expect(tokenize('contrato firmante:"Olga Ruiz" estado:completada')).toEqual(["contrato", 'firmante:"Olga Ruiz"', "estado:completada"]);
  });

  it("setCriterion reemplaza el criterio (también con alias) y conserva el resto", () => {
    expect(setCriterion("contrato envía:javier firmado:2025", "firmado", "2026")).toBe("contrato envía:javier firmado:2026");
    expect(setCriterion("contrato envía:javier", "emisor", "Olga Ruiz")).toBe('contrato emisor:"Olga Ruiz"');
    expect(setCriterion("contrato estado:pendiente", "estado", "")).toBe("contrato");
  });

  it("removeCriterion quita un valor de una lista o la ficha completa", () => {
    expect(removeCriterion("x estado:pendiente,completada", "estado", "completada")).toBe("x estado:pendiente");
    expect(removeCriterion('x firmante:"Olga Ruiz"', "firmante", "Olga Ruiz")).toBe("x");
    expect(removeCriterion("x firmado:2026", "estado", "2026")).toBe("x firmado:2026");
  });

  it("criterionValue lee el último valor", () => {
    expect(criterionValue("estado:pendiente método:passkey estado:completada", "estado")).toBe("completada");
    expect(criterionValue("método:passkey", "metodo")).toBe("passkey");
    expect(criterionValue("nada", "estado")).toBe("");
  });

  it("rangos y semanas", () => {
    expect(rangeValue("2026-03-01", "2026-03-15")).toBe("2026-03-01..2026-03-15");
    expect(rangeValue("2026-03-01", "")).toBe("2026-03-01..");
    expect(rangeValue("2026-03-01", "2026-03-01")).toBe("2026-03-01");
    expect(rangeValue("", "")).toBe("");
    expect(weekValue("2026-W11")).toBe("2026-S11");
    expect(weekValue("")).toBe("");
  });
});

describe("toggleListValue", () => {
  it("agrega y quita valores de una lista sin tocar el resto", async () => {
    const { toggleListValue, hasListValue } = await import("@/services/search-service");
    const a = toggleListValue("contrato", "estado", "completada");
    expect(a).toBe("contrato estado:completada");
    const b = toggleListValue(a, "estado", "en-firma");
    expect(b).toBe("contrato estado:completada,en-firma");
    expect(hasListValue(b, "estado", "EN-FIRMA")).toBe(true);
    expect(toggleListValue(b, "estado", "completada")).toBe("contrato estado:en-firma");
    expect(toggleListValue("estado:completada", "estado", "completada")).toBe("");
  });
});
