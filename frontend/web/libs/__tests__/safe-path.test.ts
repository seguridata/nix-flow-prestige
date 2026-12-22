import { describe, expect, it } from "vitest";

import { safePath } from "@/libs/safe-path";

describe("safePath", () => {
  it("conserva las rutas de Prestige", () => {
    expect(safePath("/documents/d1?ver=firmas")).toBe("/documents/d1?ver=firmas");
  });

  it.each(["//otro.sitio", "/\\otro.sitio", "/\t/otro.sitio", "https://otro.sitio", "", null, undefined])("manda al inicio con %j", (path) => {
    expect(safePath(path)).toBe("/");
  });
});
