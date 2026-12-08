import { describe, expect, it } from "vitest";
import { CONFIG_SECTIONS, filterByRoles, visibleGroups } from "@/components/layout/nav-config";

const hrefs = (groups: ReturnType<typeof visibleGroups>) => groups.flatMap((g) => g.items.map((i) => i.href as string));

describe("navegación y Configuración", () => {
  it("la barra lateral ya no lleva Mi seguridad, Operación ni Conexiones", () => {
    const all = hrefs(visibleGroups(["admin", "sender", "rh"]));
    for (const moved of ["/mi-seguridad", "/operations", "/conexiones", "/configuracion/seguridad", "/configuracion/operacion", "/configuracion/conexiones"]) {
      expect(all).not.toContain(moved);
    }
  });

  it("admin ve todo en Configuración, agrupado", () => {
    const sections = filterByRoles(CONFIG_SECTIONS, ["admin"]);
    expect(sections.map((s) => s.id)).toEqual(["cuenta", "procesos", "sistema"]);
    expect(hrefs(sections)).toEqual(
      expect.arrayContaining(["/configuracion/seguridad", "/process", "/flujos", "/tablas-consulta", "/configuracion/operacion", "/configuracion/conexiones"]),
    );
  });

  it("un firmante solo ve su seguridad", () => {
    expect(hrefs(filterByRoles(CONFIG_SECTIONS, ["signer"]))).toEqual(["/configuracion/seguridad"]);
  });

  it("RH ve Operación pero no Conexiones ni procesos", () => {
    const rh = hrefs(filterByRoles(CONFIG_SECTIONS, ["rh"]));
    expect(rh).toEqual(["/configuracion/seguridad", "/configuracion/operacion"]);
  });
});
