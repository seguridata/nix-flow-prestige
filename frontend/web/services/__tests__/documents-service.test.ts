import { afterEach, describe, expect, it, vi } from "vitest";
import { createDocument, DIRECT_UPLOAD_MAX_BYTES } from "@/services/documents-service";

type Call = { url: string; method: string; body: unknown };

function mockFetch(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const c = { url, method: init.method ?? "GET", body: init.body };
      calls.push(c);
      return handler(c);
    }),
  );
  return calls;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const pdf = (size: number) => new File([new Uint8Array(size)], "contrato.pdf", { type: "application/pdf" });

afterEach(() => vi.unstubAllGlobals());

describe("createDocument", () => {
  it("un PDF chico va en una sola petición multipart", async () => {
    const calls = mockFetch(() => json({ id: "d1" }));
    await expect(createDocument({ caseId: "c1", file: pdf(1000) })).resolves.toEqual({ id: "d1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "/api/bff/documents", method: "POST" });
    expect(calls[0]!.body).toBeInstanceOf(FormData);
  });

  it("uno grande va por partes, cada una por debajo del límite de Vercel", async () => {
    const size = DIRECT_UPLOAD_MAX_BYTES * 2 + 10;
    const calls = mockFetch((c) =>
      c.url.endsWith("/documents/uploads")
        ? json({ uploadId: "u1", partBytes: DIRECT_UPLOAD_MAX_BYTES, totalParts: 3, maxBytes: 25 * 1024 * 1024 })
        : c.url.endsWith("/complete")
          ? json({ id: "d2" })
          : json({ received: 1 }),
    );
    const progress: number[] = [];
    await expect(createDocument({ caseId: "c1", file: pdf(size), onProgress: (f) => progress.push(f) })).resolves.toEqual({ id: "d2" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/bff/documents/uploads",
      "PUT /api/bff/documents/uploads/u1/parts/0",
      "PUT /api/bff/documents/uploads/u1/parts/1",
      "PUT /api/bff/documents/uploads/u1/parts/2",
      "POST /api/bff/documents/uploads/u1/complete",
    ]);
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ caseId: "c1", filename: "contrato.pdf", size });
    expect(calls.slice(1, 4).map((c) => (c.body as Blob).size)).toEqual([DIRECT_UPLOAD_MAX_BYTES, DIRECT_UPLOAD_MAX_BYTES, 10]);
    expect(progress.at(-1)).toBe(1);
  });

  it("un 413 sin cuerpo (del proxy de Vercel) se explica en español y nombra el archivo", async () => {
    mockFetch(() => new Response("Request Entity Too Large", { status: 413 }));
    await expect(createDocument({ caseId: "c1", file: pdf(1000) })).rejects.toThrow("«contrato.pdf»: El archivo es demasiado grande para subirlo.");
  });

  it("el 413 del BFF conserva su mensaje con el tope", async () => {
    mockFetch(() => json({ statusCode: 413, message: "El archivo pasa del tamaño máximo permitido (25 MB)." }, 413));
    await expect(createDocument({ caseId: "c1", file: pdf(DIRECT_UPLOAD_MAX_BYTES + 1) })).rejects.toThrow(
      "«contrato.pdf»: El archivo pasa del tamaño máximo permitido (25 MB).",
    );
  });
});
