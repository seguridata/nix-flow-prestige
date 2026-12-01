// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import forge from "node-forge";
import { describe, expect, it, vi } from "vitest";

import { isHashStale, runMultilateralSign } from "@/libs/multilateral-flow";
import type { MultilateralMaterial } from "@/libs/multilateral-material";

const PASSWORD = "contraseña-secreta-de-prueba";

function makeMaterial(over: { expired?: boolean } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(over.expired ? "2020-01-01" : "2026-01-01");
  cert.validity.notAfter = new Date(over.expired ? "2021-01-01" : "2046-01-01");
  const attrs = [{ name: "commonName", value: "Firmante de Prueba" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs8", format: "pem" }).toString()), forge.md.sha256.create());
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: PASSWORD }).toString();
  const material: MultilateralMaterial = { certificatePem: forge.pki.certificateToPem(cert), privateKeyPem, password: PASSWORD };
  return material;
}

const HASH = "ab".repeat(32);
const material = makeMaterial();

class StaleError extends Error {
  body = { error: "MULTILATERAL_HASH_STALE" };
}

describe("runMultilateralSign", () => {
  it("valida en local, pide el hash con el certificado público, firma y envía el PKCS#7", async () => {
    const order: string[] = [];
    const begin = vi.fn(async (certificateB64: string) => {
      order.push("begin");
      expect(Buffer.from(certificateB64, "base64").toString("utf8")).toBe(material.certificatePem);
      return { hash: HASH };
    });
    const sign = vi.fn(async (pkcs7: string | undefined) => (order.push("sign"), { ok: true, pkcs7 }));
    const out = await runMultilateralSign({ material, begin, sign });
    expect(order).toEqual(["begin", "sign"]);
    expect(out.ok).toBe(true);
    expect(typeof out.pkcs7).toBe("string");
    expect(Buffer.from(out.pkcs7!, "base64").length).toBeGreaterThan(500);
  });

  it("si el servicio ya tiene la firma, envía sin PKCS#7", async () => {
    const sign = vi.fn(async (pkcs7: string | undefined) => pkcs7);
    await runMultilateralSign({ material, begin: async () => ({ registered: true }), sign });
    expect(sign).toHaveBeenCalledWith(undefined);
  });

  it("un error local (contraseña, llave ajena, vencido) se rechaza ANTES de pedir nada al servidor", async () => {
    for (const bad of [
      { ...material, password: "mal-puesta" },
      { ...material, privateKeyPem: makeMaterial().privateKeyPem },
      makeMaterial({ expired: true }),
    ]) {
      const begin = vi.fn(async () => ({ hash: HASH }));
      const sign = vi.fn(async () => undefined);
      await expect(runMultilateralSign({ material: bad, begin, sign })).rejects.toThrow();
      expect(begin).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
    }
  });

  it("si el hash caducó, repite desde pedir el hash una sola vez con el hash nuevo", async () => {
    const hashes = [HASH, "cd".repeat(32)];
    const begin = vi.fn(async () => ({ hash: hashes.shift()! }));
    let first = true;
    const sign = vi.fn(async (pkcs7: string | undefined) => {
      if (first) {
        first = false;
        throw new StaleError("hash caducado");
      }
      return pkcs7;
    });
    await expect(runMultilateralSign({ material, begin, sign })).resolves.toBeTypeOf("string");
    expect(begin).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenCalledTimes(2);
  });

  it("un segundo hash caducado ya no se reintenta", async () => {
    const begin = vi.fn(async () => ({ hash: HASH }));
    const sign = vi.fn(async () => {
      throw new StaleError("hash caducado");
    });
    await expect(runMultilateralSign({ material, begin, sign })).rejects.toBeInstanceOf(StaleError);
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("cualquier otro error del servidor se propaga sin reintentar", async () => {
    const begin = vi.fn(async () => ({ hash: HASH }));
    const sign = vi.fn(async () => {
      throw new Error("El servicio no está disponible");
    });
    await expect(runMultilateralSign({ material, begin, sign })).rejects.toThrow(/no está disponible/);
    expect(begin).toHaveBeenCalledTimes(1);
  });

  it("nada de lo que se manda al servidor contiene la llave ni la contraseña", async () => {
    const calls: unknown[] = [];
    await runMultilateralSign({
      material,
      begin: async (c) => (calls.push(c), { hash: HASH }),
      sign: async (p) => (calls.push(p), undefined),
    });
    const text = JSON.stringify(calls);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(Buffer.from(material.privateKeyPem).toString("base64"));
    expect(Buffer.from(text, "utf8").toString()).not.toContain("PRIVATE KEY");
  });
});

describe("isHashStale", () => {
  it("reconoce el código en un ApiError (body.error) y en un PublicLinkError (code)", () => {
    expect(isHashStale(new StaleError("x"))).toBe(true);
    expect(isHashStale(Object.assign(new Error("x"), { code: "MULTILATERAL_HASH_STALE" }))).toBe(true);
    expect(isHashStale(new Error("otro"))).toBe(false);
    expect(isHashStale(null)).toBe(false);
  });
});
