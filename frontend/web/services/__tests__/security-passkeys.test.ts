import { afterEach, describe, expect, it, vi } from "vitest";

const startRegistration = vi.fn();
vi.mock("@simplewebauthn/browser", () => ({ startRegistration: (...a: unknown[]) => startRegistration(...a) }));

import { registerPasskey, revokePasskey } from "@/services/security-service";

afterEach(() => {
  vi.unstubAllGlobals();
  startRegistration.mockReset();
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("registerPasskey", () => {
  it("pide el challenge, abre el diálogo con esas opciones y manda la respuesta con el nombre recortado", async () => {
    const options = { challenge: "Y2hhbA", rp: { name: "Prestige", id: "localhost" } };
    const attestation = { id: "cred", rawId: "cred", type: "public-key", response: {} };
    const created = { id: "pk-1", label: "Laptop", transports: [], createdAt: "2026-12-08T00:00:00Z", lastUsedAt: null };
    const fetchFn = vi.fn().mockResolvedValueOnce(json(201, options)).mockResolvedValueOnce(json(201, created));
    vi.stubGlobal("fetch", fetchFn);
    startRegistration.mockResolvedValue(attestation);

    await expect(registerPasskey("  Laptop ")).resolves.toEqual(created);
    expect((fetchFn.mock.calls[0] as [string])[0]).toBe("/api/bff/me/passkeys/begin");
    expect(startRegistration).toHaveBeenCalledWith({ optionsJSON: options });
    const [url, init] = fetchFn.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/api/bff/me/passkeys/finish");
    expect(JSON.parse(String(init.body))).toEqual({ response: attestation, label: "Laptop" });
  });

  it("si el usuario cancela el diálogo no se llama a finish", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json(201, { challenge: "x" }));
    vi.stubGlobal("fetch", fetchFn);
    startRegistration.mockRejectedValue(Object.assign(new Error("cancelado"), { name: "NotAllowedError" }));
    await expect(registerPasskey()).rejects.toThrow("cancelado");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("revokePasskey", () => {
  it("usa DELETE sobre la passkey con el id escapado", async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(200, { ok: true }));
    vi.stubGlobal("fetch", fetchFn);
    await revokePasskey("a/b");
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/bff/me/passkeys/a%2Fb");
    expect(init.method).toBe("DELETE");
  });
});
