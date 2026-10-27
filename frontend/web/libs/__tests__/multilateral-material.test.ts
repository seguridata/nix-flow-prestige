import { describe, expect, it } from "vitest";

import {
  EMPTY_MATERIAL,
  MAX_PEM_BYTES,
  buildMultilateralFields,
  isMaterialReady,
  needsPassword,
  readPemFile,
  toBase64,
} from "@/libs/multilateral-material";

const CERT = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
const PLAIN_KEY = "-----BEGIN PRIVATE KEY-----\nS0VZ\n-----END PRIVATE KEY-----\n";
const ENCRYPTED_KEY = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nS0VZ\n-----END ENCRYPTED PRIVATE KEY-----\n";
const LEGACY_ENCRYPTED_KEY =
  "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\nS0VZ\n-----END RSA PRIVATE KEY-----\n";

const pemFile = (text: string, name = "cert.pem") => new File([text], name, { type: "application/x-pem-file" });

describe("readPemFile", () => {
  it("devuelve el texto de un archivo PEM", async () => {
    const pem = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
    await expect(readPemFile(pemFile(pem))).resolves.toBe(pem);
  });

  it("rechaza un archivo que no es PEM (por ejemplo un .cer en DER)", async () => {
    await expect(readPemFile(pemFile("0\u0082binario sin cabecera"))).rejects.toThrow(/PEM/);
  });

  it("rechaza un archivo de más de 16 KB", async () => {
    const big = "-----BEGIN CERTIFICATE-----\n" + "A".repeat(MAX_PEM_BYTES) + "\n-----END CERTIFICATE-----\n";
    await expect(readPemFile(pemFile(big))).rejects.toThrow(/16 KB/);
  });
});

describe("toBase64", () => {
  it("codifica y se puede decodificar de vuelta, incluso con acentos", () => {
    const text = "-----BEGIN PRIVATE KEY-----\nclave ñandú\n-----END PRIVATE KEY-----\n";
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(toBase64(text)), (c) => c.charCodeAt(0)));
    expect(decoded).toBe(text);
  });
});

describe("buildMultilateralFields", () => {
  it("devuelve los tres campos del DTO con certificado y llave en base64 y la contraseña tal cual", () => {
    const out = buildMultilateralFields({ certificatePem: "CERT", privateKeyPem: "KEY", password: "p@ss" });
    expect(out).toEqual({
      multilateralCertificate: toBase64("CERT"),
      multilateralPrivateKey: toBase64("KEY"),
      multilateralPassword: "p@ss",
    });
  });
});

describe("needsPassword", () => {
  it("una llave cifrada (PKCS#8 o PEM clásico) necesita contraseña", () => {
    expect(needsPassword(ENCRYPTED_KEY)).toBe(true);
    expect(needsPassword(LEGACY_ENCRYPTED_KEY)).toBe(true);
  });

  it("una llave sin cifrar no la necesita", () => {
    expect(needsPassword(PLAIN_KEY)).toBe(false);
  });

  it("sin llave todavía no exige contraseña", () => {
    expect(needsPassword("")).toBe(false);
  });
});

describe("isMaterialReady", () => {
  it("el material vacío no está listo", () => {
    expect(isMaterialReady(EMPTY_MATERIAL)).toBe(false);
  });

  it("falta el certificado o la llave: no está listo", () => {
    expect(isMaterialReady({ certificatePem: "", privateKeyPem: PLAIN_KEY, password: "" })).toBe(false);
    expect(isMaterialReady({ certificatePem: CERT, privateKeyPem: "", password: "x" })).toBe(false);
  });

  it("llave cifrada sin contraseña: no está listo; con contraseña sí", () => {
    expect(isMaterialReady({ certificatePem: CERT, privateKeyPem: ENCRYPTED_KEY, password: "" })).toBe(false);
    expect(isMaterialReady({ certificatePem: CERT, privateKeyPem: ENCRYPTED_KEY, password: "clave" })).toBe(true);
  });

  it("llave sin cifrar: está listo sin contraseña", () => {
    expect(isMaterialReady({ certificatePem: CERT, privateKeyPem: PLAIN_KEY, password: "" })).toBe(true);
  });

  it("EMPTY_MATERIAL no se puede mutar desde fuera", () => {
    expect(Object.isFrozen(EMPTY_MATERIAL)).toBe(true);
  });
});
