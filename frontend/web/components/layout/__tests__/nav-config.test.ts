import { describe, expect, it } from "vitest";
import { CONFIG_SECTIONS, filterByRoles, isActive, isGroupActive, visibleGroups } from "@/components/layout/nav-config";

const hrefs = (groups: ReturnType<typeof visibleGroups>) => groups.flatMap((g) => g.items.map((i) => i.href as string));

describe("navegación y Configuración", () => {
  it("la barra lateral ya no lleva Mi seguridad, Operación ni Conexiones", () => {
    const all = hrefs(visibleGroups(["admin", "sender", "rh"]));
    for (const moved of ["/mi-seguridad", "/operations", "/conexiones", "/configuracion/seguridad", "/configuracion/usuarios", "/configuracion/operacion", "/configuracion/conexiones"]) {
      expect(all).not.toContain(moved);
    }
  });

  it("la barra superior nombra cinco destinos y el Taller vive fuera", () => {
    const groups = visibleGroups(["admin", "sender", "rh"]);
    expect(groups.map((g) => g.label)).toEqual(["Inicio", "Bandeja", "Expedientes", "Personas", "Verificar"]);
    expect(hrefs(groups)).not.toEqual(expect.arrayContaining(["/process"]));
    expect(hrefs(groups)).not.toContain("/flujos");
  });

  it("un firmante no ve Personas ni Plantillas", () => {
    const groups = visibleGroups(["signer"]);
    expect(groups.map((g) => g.id)).toEqual(["inicio", "bandeja", "expedientes", "verificar"]);
    expect(hrefs(groups)).not.toContain("/plantillas");
  });

  it("Expedientes se enciende en el detalle de un documento", () => {
    const expedientes = visibleGroups(["sender"]).find((g) => g.id === "expedientes")!;
    expect(isGroupActive("/documents/abc/evidence", expedientes)).toBe(true);
    expect(isGroupActive("/inbox", expedientes)).toBe(false);
  });

  it("en la mesa de control se enciende Personas y solo su enlace", () => {
    const personas = visibleGroups(["rh"]).find((g) => g.id === "personas")!;
    expect(isGroupActive("/onboarding/mesa", personas)).toBe(true);
    expect(personas.items.filter((i) => isActive("/onboarding/mesa", i.href)).map((i) => i.label)).toEqual(["Mesa de control"]);
    expect(personas.items.filter((i) => isActive("/onboarding/o1", i.href)).map((i) => i.label)).toEqual(["Altas de identidad"]);
  });

  it("admin ve todo en Configuración, agrupado", () => {
    const sections = filterByRoles(CONFIG_SECTIONS, ["admin"]);
    expect(sections.map((s) => s.id)).toEqual(["cuenta", "procesos", "sistema"]);
    expect(hrefs(sections)).toEqual(
      expect.arrayContaining(["/configuracion/seguridad", "/process", "/flujos", "/tablas-consulta", "/configuracion/usuarios", "/configuracion/operacion", "/configuracion/conexiones"]),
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
