import { afterEach, describe, expect, it, vi } from "vitest";

import { isHashStale } from "@/libs/multilateral-flow";
import { PublicLinkError, beginPublicMultilateral, signPublicLink } from "@/services/public-sign-service";
import { beginMultilateral, signRequest } from "@/services/signature-requests-service";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body: unknown) {
  const fn = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

const sent = (fn: ReturnType<typeof stubFetch>) => {
  const [url, init] = fn.mock.calls[0] as [string, RequestInit];
  return { url, method: init.method, body: JSON.parse(String(init.body)) as Record<string, unknown> };
};

describe("beginMultilateral (interno)", () => {
  it("manda solo el certificado público a la ruta begin y devuelve el hash", async () => {
    const fn = stubFetch(201, { hash: "ab".repeat(32) });
    await expect(beginMultilateral("sr 1", "Q0VSVA==")).resolves.toEqual({ hash: "ab".repeat(32) });
    expect(sent(fn)).toEqual({ url: "/api/bff/signature-requests/sr%201/multilateral/begin", method: "POST", body: { certificate: "Q0VSVA==" } });
  });

  it("si hay passkey, la aserción viaja en begin (el BFF la comprueba sin gastarla)", async () => {
    const fn = stubFetch(201, { hash: "ab".repeat(32) });
    await beginMultilateral("sr-1", "Q0VSVA==", "as-1");
    expect(sent(fn).body).toEqual({ certificate: "Q0VSVA==", passkeyAssertionId: "as-1" });
  });

  it("devuelve registered cuando la firma ya está en el servicio", async () => {
    stubFetch(201, { registered: true });
    await expect(beginMultilateral("sr-1", "Q0VSVA==")).resolves.toEqual({ registered: true });
  });

  it("un 409 de hash caducado se reconoce como tal para reintentar", async () => {
    stubFetch(409, { error: "MULTILATERAL_HASH_STALE", message: "El hash a firmar caducó" });
    const error = await beginMultilateral("sr-1", "Q0VSVA==").catch((e) => e);
    expect(isHashStale(error)).toBe(true);
  });
});

describe("beginPublicMultilateral (portal)", () => {
  it("manda solo el certificado público a la ruta begin del enlace", async () => {
    const fn = stubFetch(201, { hash: "cd".repeat(32) });
    await expect(beginPublicMultilateral("tok/1", "Q0VSVA==")).resolves.toEqual({ hash: "cd".repeat(32) });
    expect(sent(fn)).toEqual({ url: "/api/public-sign/tok%2F1/multilateral/begin", method: "POST", body: { certificate: "Q0VSVA==" } });
  });

  it("si hay passkey, la aserción viaja en begin del enlace público", async () => {
    const fn = stubFetch(201, { hash: "cd".repeat(32) });
    await beginPublicMultilateral("tok", "Q0VSVA==", "as-2");
    expect(sent(fn).body).toEqual({ certificate: "Q0VSVA==", passkeyAssertionId: "as-2" });
  });

  it("expone el código del error del BFF y se reconoce el hash caducado", async () => {
    stubFetch(409, { error: "MULTILATERAL_HASH_STALE", message: "El hash a firmar caducó" });
    const error = await beginPublicMultilateral("tok", "Q0VSVA==").catch((e) => e);
    expect(error).toBeInstanceOf(PublicLinkError);
    expect(error.code).toBe("MULTILATERAL_HASH_STALE");
    expect(error.status).toBe(409);
    expect(isHashStale(error)).toBe(true);
  });

  it("un error sin código sigue siendo un PublicLinkError normal", async () => {
    stubFetch(404, { message: "Enlace no encontrado" });
    const error = await beginPublicMultilateral("tok", "Q0VSVA==").catch((e) => e);
    expect(error.code).toBeUndefined();
    expect(isHashStale(error)).toBe(false);
  });
});

describe("firmar con MULTILATERAL manda solo el PKCS#7", () => {
  it("interno: el cuerpo lleva multilateralPkcs7 y ningún campo de llave", async () => {
    const fn = stubFetch(201, {});
    await signRequest("sr-1", { method: "MULTILATERAL", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
    expect(sent(fn).body).toEqual({ method: "MULTILATERAL", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
  });

  it("público: el cuerpo lleva multilateralPkcs7 y ningún campo de llave", async () => {
    const fn = stubFetch(201, { status: "FIRMADO" });
    await signPublicLink("tok", { method: "MULTILATERAL", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
    expect(sent(fn).body).toEqual({ method: "MULTILATERAL", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
  });

  it("sin PKCS#7 (firma ya registrada) manda solo el método y el consentimiento", async () => {
    const fn = stubFetch(201, {});
    await signRequest("sr-1", { method: "MULTILATERAL", consentAccepted: true });
    expect(sent(fn).body).toEqual({ method: "MULTILATERAL", consentAccepted: true });
  });
});
