import { describe, expect, it, vi } from "vitest";

import { pickMode } from "@/hooks/use-dictation";

const R = (answers: Record<string, string>) =>
  Object.assign(function () {}, {
    available: vi.fn(async ({ langs }: { langs: string[] }) => answers[langs[0]!] ?? "unavailable"),
  }) as never;

describe("pickMode (dictado en el equipo primero)", () => {
  it("usa el reconocimiento local si hay español en el equipo", async () => {
    expect(await pickMode(R({ "es-MX": "unavailable", "es-ES": "available" }))).toEqual({ mode: "local", lang: "es-ES" });
  });
  it("propone descargar el paquete local antes que la nube", async () => {
    expect(await pickMode(R({ "es-MX": "downloadable" }))).toEqual({ mode: "install", lang: "es-MX" });
  });
  it("solo cae a la nube si no hay opción local (y la nube pide permiso aparte)", async () => {
    expect(await pickMode(R({}))).toEqual({ mode: "cloud", lang: "es-MX" });
    expect(await pickMode(function () {} as never)).toEqual({ mode: "cloud", lang: "es-MX" });
  });
});
