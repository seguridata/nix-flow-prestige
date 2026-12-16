import { describe, expect, it } from "vitest";

import {
  EMPTY_MATERIAL,
  MAX_PEM_BYTES,
  isMaterialReady,
  needsPassword,
  readCertificateFile,
  readPrivateKeyFile,
  toBase64,
} from "@/libs/multilateral-material";

const CERT = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
const PLAIN_KEY = "-----BEGIN PRIVATE KEY-----\nS0VZ\n-----END PRIVATE KEY-----\n";
const ENCRYPTED_KEY = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nS0VZ\n-----END ENCRYPTED PRIVATE KEY-----\n";
const LEGACY_ENCRYPTED_KEY =
  "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\nS0VZ\n-----END RSA PRIVATE KEY-----\n";

const pemFile = (text: string, name = "cert.pem") => new File([text], name, { type: "application/x-pem-file" });

describe("lectura de archivos PEM", () => {
  it("devuelve el texto de un certificado PEM", async () => {
    await expect(readCertificateFile(pemFile(CERT))).resolves.toBe(CERT);
  });

  it("devuelve el texto de una llave PEM", async () => {
    await expect(readPrivateKeyFile(pemFile(ENCRYPTED_KEY, "k.pem"))).resolves.toBe(ENCRYPTED_KEY);
  });

  it("no acepta una llave en el campo del certificado ni al revés", async () => {
    await expect(readCertificateFile(pemFile(PLAIN_KEY))).rejects.toThrow(/no contiene un certificado/);
    await expect(readPrivateKeyFile(pemFile(CERT))).rejects.toThrow(/no contiene una llave/);
  });

  it("rechaza un archivo que no es certificado ni llave", async () => {
    await expect(readCertificateFile(pemFile("hola, no soy un certificado"))).rejects.toThrow(/\.cer/);
    await expect(readPrivateKeyFile(pemFile("hola, no soy una llave"))).rejects.toThrow(/\.key/);
  });

  it("rechaza un archivo de más de 16 KB", async () => {
    const big = "-----BEGIN CERTIFICATE-----\n" + "A".repeat(MAX_PEM_BYTES) + "\n-----END CERTIFICATE-----\n";
    await expect(readCertificateFile(pemFile(big))).rejects.toThrow(/16 KB/);
  });
});

describe("toBase64", () => {
  it("codifica y se puede decodificar de vuelta, incluso con acentos", () => {
    const text = "-----BEGIN PRIVATE KEY-----\nclave ñandú\n-----END PRIVATE KEY-----\n";
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(toBase64(text)), (c) => c.charCodeAt(0)));
    expect(decoded).toBe(text);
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
