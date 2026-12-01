// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * La firma multilateral se hace en el navegador y al BFF solo viaja el PKCS#7. Barrido estático: ningún archivo de
 * producción de la web debe nombrar campos de llave, contraseña o certificado como cuerpo de una petición.
 */
const ROOT = join(__dirname, "..", "..");
const DIRS = ["app", "components", "libs", "services", "hooks"];
const FORBIDDEN = /multilateralPrivateKey|multilateralPassword|multilateralCertificate\b|buildMultilateralFields/;

function files(path: string): string[] {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(path).flatMap((name) => {
    const full = join(path, name);
    if (name === "node_modules" || name === "__tests__" || name === ".next") return [];
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

describe("la web nunca arma una petición con la llave, la contraseña o el certificado", () => {
  const sources = DIRS.flatMap((d) => files(join(ROOT, d))).filter((f) => /\.(ts|tsx)$/.test(f));

  it("barre un conjunto no vacío de archivos", () => {
    expect(sources.length).toBeGreaterThan(50);
  });

  it("ningún archivo de producción menciona esos campos", () => {
    const offenders = sources.filter((f) => FORBIDDEN.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f).replace(/\\/g, "/"));
    expect(offenders).toEqual([]);
  });
});
