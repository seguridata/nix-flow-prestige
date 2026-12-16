// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import forge from "node-forge";
import { describe, expect, it } from "vitest";

import { derToPem, needsPassword, readCertificateFile, readPrivateKeyFile } from "@/libs/multilateral-material";
import { prepareMultilateralSigner } from "@/libs/multilateral-sign";

/**
 * El SAT entrega la e.firma como `.cer` (X.509 en DER) y `.key` (PKCS#8 cifrado en DER, PBES2 + DES-EDE3-CBC).
 * Aquí se fabrican archivos con esa misma forma y se comprueba que se leen y firman en el navegador.
 */
const PASSWORD = "contraseña-de-prueba";
const NOW = new Date("2026-12-01T12:00:00Z");

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const cert = forge.pki.createCertificate();
cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
cert.serialNumber = "3330303031303030303030353030303033343136";
cert.validity.notBefore = new Date("2026-01-01T00:00:00Z");
cert.validity.notAfter = new Date("2030-01-01T00:00:00Z");
cert.setSubject([{ name: "commonName", value: "Contribuyente de Prueba" }]);
cert.setIssuer([{ name: "commonName", value: "AC de Prueba" }]);
cert.sign(forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs8", format: "pem" }).toString()), forge.md.sha256.create());

const cerDer = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), "binary");
const keyDer = privateKey.export({ type: "pkcs8", format: "der", cipher: "des-ede3-cbc", passphrase: PASSWORD });
const plainKeyDer = privateKey.export({ type: "pkcs8", format: "der" });
const pkcs1Der = privateKey.export({ type: "pkcs1", format: "der" });

const file = (bytes: Uint8Array, name: string) => new File([Uint8Array.from(bytes)], name);

describe(".cer y .key en DER (formato del SAT)", () => {
  it("convierte el .cer a PEM sin alterar los bytes", async () => {
    const pem = await readCertificateFile(file(cerDer, "e.firma.cer"));
    expect(pem).toBe(derToPem(cerDer, "CERTIFICATE"));
    expect(forge.pki.certificateFromPem(pem).serialNumber).toBe(cert.serialNumber);
  });

  it("reconoce el .key cifrado y exige contraseña", async () => {
    const pem = await readPrivateKeyFile(file(keyDer, "e.firma.key"));
    expect(pem).toContain("BEGIN ENCRYPTED PRIVATE KEY");
    expect(needsPassword(pem)).toBe(true);
  });

  it("reconoce llaves DER sin cifrar (PKCS#8 y PKCS#1)", async () => {
    await expect(readPrivateKeyFile(file(plainKeyDer, "k.key"))).resolves.toContain("BEGIN PRIVATE KEY");
    await expect(readPrivateKeyFile(file(pkcs1Der, "k.key"))).resolves.toContain("BEGIN RSA PRIVATE KEY");
  });

  it("no confunde el .cer con una llave", async () => {
    await expect(readPrivateKeyFile(file(cerDer, "e.firma.cer"))).rejects.toThrow(/\.key/);
  });

  it("rechaza DER truncado", async () => {
    await expect(readCertificateFile(file(cerDer.subarray(0, 100), "roto.cer"))).rejects.toThrow(/\.cer/);
    await expect(readPrivateKeyFile(file(keyDer.subarray(0, 100), "roto.key"))).rejects.toThrow(/\.key/);
  });

  it("firma con el .cer y el .key leídos; la contraseña equivocada no abre la llave", async () => {
    const certificatePem = await readCertificateFile(file(cerDer, "e.firma.cer"));
    const privateKeyPem = await readPrivateKeyFile(file(keyDer, "e.firma.key"));
    const signer = await prepareMultilateralSigner({ certificatePem, privateKeyPem, password: PASSWORD, now: NOW });
    expect(signer.signHash("ab".repeat(32))).toMatch(/^[A-Za-z0-9+/]+=*$/);
    await expect(
      prepareMultilateralSigner({ certificatePem, privateKeyPem, password: "otra", now: NOW }),
    ).rejects.toThrow(/No se pudo abrir la llave/);
  });
});
