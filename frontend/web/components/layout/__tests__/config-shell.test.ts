import { describe, expect, it } from "vitest";
import { CONFIG_SECTIONS } from "@/components/layout/nav-config";
import { filterConfigSections } from "@/components/layout/config-shell";

describe("filterConfigSections", () => {
  it("sin texto deja el índice completo", () => {
    expect(filterConfigSections(CONFIG_SECTIONS, "  ")).toBe(CONFIG_SECTIONS);
  });

  it("busca en nombre y descripción, sin acentos ni mayúsculas", () => {
    const labels = (q: string) => filterConfigSections(CONFIG_SECTIONS, q).flatMap((g) => g.items.map((i) => i.label));
    expect(labels("operacion")).toEqual(["Operación"]);
    expect(labels("PASSKEY")).toEqual(["Mi seguridad"]);
    expect(labels("mcp")).toEqual(["Conexiones"]);
  });

  it("quita los grupos que se quedan sin elementos", () => {
    const groups = filterConfigSections(CONFIG_SECTIONS, "marca");
    expect(groups.map((g) => g.id)).toEqual(["sistema"]);
  });

  it("sin coincidencias devuelve una lista vacía", () => {
    expect(filterConfigSections(CONFIG_SECTIONS, "zzz")).toEqual([]);
  });
});
