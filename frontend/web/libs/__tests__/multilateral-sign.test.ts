// @vitest-environment node
import { X509Certificate, constants, generateKeyPairSync, publicDecrypt } from "node:crypto";
import forge from "node-forge";
import { describe, expect, it } from "vitest";

import { prepareMultilateralSigner, signMultilateralHash } from "@/libs/multilateral-sign";

const PASSWORD = "contraseña-secreta-de-prueba";
const HASH = "ab".repeat(32);
const NOW = new Date("2026-12-01T12:00:00Z");

interface Fixture {
  certificatePem: string;
  /** PKCS#8 sin cifrar. */
  plain: string;
  /** PKCS#1 sin cifrar. */
  plainPkcs1: string;
  encrypted: (cipher: "aes-256-cbc" | "aes-128-cbc" | "des-ede3-cbc") => string;
  encryptedPkcs1: string;
}

function makeFixture(opts: { cn?: string; notBefore?: Date; notAfter?: Date } = {}): Fixture {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  cert.serialNumber = "01a2b3c4d5";
  cert.validity.notBefore = opts.notBefore ?? new Date("2026-01-01T00:00:00Z");
  cert.validity.notAfter = opts.notAfter ?? new Date("2036-01-01T00:00:00Z");
  const attrs = [{ name: "commonName", value: opts.cn ?? "Firmante de Prueba" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs8", format: "pem" }).toString()), forge.md.sha256.create());
  return {
    certificatePem: forge.pki.certificateToPem(cert),
    plain: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    plainPkcs1: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
    encrypted: (cipher) => privateKey.export({ type: "pkcs8", format: "pem", cipher, passphrase: PASSWORD }).toString(),
    encryptedPkcs1: privateKey.export({ type: "pkcs1", format: "pem", cipher: "aes-256-cbc", passphrase: PASSWORD }).toString(),
  };
}

const fx = makeFixture();
const input = (over: Partial<Parameters<typeof signMultilateralHash>[0]> = {}) => ({
  certificatePem: fx.certificatePem,
  privateKeyPem: fx.plain,
  password: "",
  hashHex: HASH,
  now: NOW,
  ...over,
});

const { asn1 } = forge;
type Node = forge.asn1.Asn1;
const kids = (n: Node | undefined): Node[] => (Array.isArray(n?.value) ? (n!.value as Node[]) : []);

const SHA256_DIGEST_INFO_PREFIX = Buffer.from("3031300d060960864801650304020105000420", "hex");

/**
 * Verificación independiente con `node:crypto`: estructura RFC 5652 SIN atributos firmados (la forma que acepta el
 * servicio de firma avanzada) y firma RSA PKCS#1 v1.5 cuyo DigestInfo es SHA-256 del hash.
 */
function inspect(pkcs7B64: string, certificatePem: string) {
  const root = asn1.fromDer(forge.util.createBuffer(Buffer.from(pkcs7B64, "base64").toString("binary")));
  const signedData = kids(kids(root)[1])[0]!;
  const fields = kids(signedData);
  const signerInfo = kids(kids(fields[fields.length - 1])[0]!);
  const signature = signerInfo[signerInfo.length - 1]!;
  const recovered = publicDecrypt(
    { key: new X509Certificate(certificatePem).publicKey, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(String(signature.value), "binary"),
  );
  const valid = recovered.length === 51 && recovered.subarray(0, 19).equals(SHA256_DIGEST_INFO_PREFIX);
  const digest = recovered.subarray(19);
  const embedded = fields.find((f) => f.tagClass === asn1.Class.CONTEXT_SPECIFIC && f.type === 0);
  const embeddedDer = embedded ? Buffer.from(asn1.toDer(kids(embedded)[0]!).getBytes(), "binary") : undefined;
  return { digest, valid, embeddedDer, signerInfoFields: signerInfo.length };
}

describe("signMultilateralHash — llaves", () => {
  it.each([
    ["PKCS#8 sin cifrar", () => ({ privateKeyPem: fx.plain })],
    ["PKCS#1 sin cifrar", () => ({ privateKeyPem: fx.plainPkcs1 })],
    ["PKCS#8 cifrada con AES-256", () => ({ privateKeyPem: fx.encrypted("aes-256-cbc"), password: PASSWORD })],
    ["PKCS#8 cifrada con AES-128", () => ({ privateKeyPem: fx.encrypted("aes-128-cbc"), password: PASSWORD })],
    ["PKCS#8 cifrada con 3DES", () => ({ privateKeyPem: fx.encrypted("des-ede3-cbc"), password: PASSWORD })],
    ["PKCS#1 cifrada", () => ({ privateKeyPem: fx.encryptedPkcs1, password: PASSWORD })],
  ])("firma con una llave %s", async (_name, over) => {
    const pkcs7 = await signMultilateralHash(input(over()));
    const out = inspect(pkcs7, fx.certificatePem);
    expect(out.valid).toBe(true);
    expect(out.digest.equals(Buffer.from(HASH, "hex"))).toBe(true);
  });
});

describe("signMultilateralHash — resultado", () => {
  it("incrusta el certificado EXACTO de la entrada (mismos bytes DER que verá el BFF)", async () => {
    const out = inspect(await signMultilateralHash(input()), fx.certificatePem);
    expect(out.embeddedDer!.equals(new X509Certificate(fx.certificatePem).raw)).toBe(true);
  });

  it("no lleva atributos firmados: la firma va directa sobre el hash", async () => {
    const out = inspect(await signMultilateralHash(input()), fx.certificatePem);
    expect(out.signerInfoFields).toBe(5); // version, sid, digestAlgorithm, signatureAlgorithm, signature
  });

  it("es determinista para la misma llave y hash", async () => {
    expect(await signMultilateralHash(input())).toBe(await signMultilateralHash(input()));
  });

  it("usa el primer certificado de un PEM con varios", async () => {
    const other = makeFixture({ cn: "Otro Certificado" });
    const pkcs7 = await signMultilateralHash(input({ certificatePem: fx.certificatePem + other.certificatePem }));
    expect(inspect(pkcs7, fx.certificatePem).valid).toBe(true);
  });
});

describe("signMultilateralHash — errores (sin eco de la llave ni de la contraseña)", () => {
  const message = async (over: Partial<Parameters<typeof signMultilateralHash>[0]>) => {
    try {
      await signMultilateralHash(input(over));
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error("debía fallar");
  };

  it("contraseña incorrecta", async () => {
    const msg = await message({ privateKeyPem: fx.encrypted("aes-256-cbc"), password: "otra-clave-mal-puesta" });
    expect(msg).toMatch(/llave/i);
    expect(msg).not.toContain("otra-clave-mal-puesta");
  });

  it("PEM de llave mal formado", async () => {
    const msg = await message({ privateKeyPem: "-----BEGIN PRIVATE KEY-----\nSECRETO-DE-PRUEBA\n-----END PRIVATE KEY-----\n" });
    expect(msg).toMatch(/llave/i);
    expect(msg).not.toContain("SECRETO-DE-PRUEBA");
  });

  it("llave que no corresponde al certificado", async () => {
    const other = makeFixture();
    expect(await message({ privateKeyPem: other.plain })).toMatch(/no corresponde/i);
  });

  it("llave EC (no RSA)", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    expect(await message({ privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() })).toMatch(/RSA|llave/i);
  });

  it("certificado vencido y aún no vigente", async () => {
    const expired = makeFixture({ notBefore: new Date("2020-01-01"), notAfter: new Date("2021-01-01") });
    expect(await message({ certificatePem: expired.certificatePem, privateKeyPem: expired.plain })).toMatch(/vencido/i);
    const future = makeFixture({ notBefore: new Date("2030-01-01"), notAfter: new Date("2031-01-01") });
    expect(await message({ certificatePem: future.certificatePem, privateKeyPem: future.plain })).toMatch(/vigente/i);
  });

  it("certificado que no es PEM", async () => {
    expect(await message({ certificatePem: "no es un certificado" })).toMatch(/certificado/i);
  });

  it("hash que no mide 32 bytes", async () => {
    expect(await message({ hashHex: "ab".repeat(20) })).toMatch(/hash/i);
    expect(await message({ hashHex: "zz".repeat(32) })).toMatch(/hash/i);
  });
});

describe("prepareMultilateralSigner — validar antes de pedir el hash", () => {
  const prepare = (over: Partial<Parameters<typeof prepareMultilateralSigner>[0]> = {}) =>
    prepareMultilateralSigner({ certificatePem: fx.certificatePem, privateKeyPem: fx.plain, password: "", ...over });

  it("rechaza sin necesitar ningún hash: contraseña incorrecta, llave ajena y certificado vencido", async () => {
    await expect(prepare({ privateKeyPem: fx.encrypted("aes-256-cbc"), password: "mal" })).rejects.toThrow(/llave/i);
    await expect(prepare({ privateKeyPem: makeFixture().plain })).rejects.toThrow(/no corresponde/i);
    const expired = makeFixture({ notBefore: new Date("2020-01-01"), notAfter: new Date("2021-01-01") });
    await expect(prepare({ certificatePem: expired.certificatePem, privateKeyPem: expired.plain })).rejects.toThrow(/vencido/i);
  });

  it("firma con la llave ya abierta y se puede usar más de una vez (reintento con otro hash)", async () => {
    const signer = await prepare({ privateKeyPem: fx.encrypted("aes-256-cbc"), password: PASSWORD });
    const first = inspect(signer.signHash(HASH), fx.certificatePem);
    const second = inspect(signer.signHash("cd".repeat(32)), fx.certificatePem);
    expect(first.valid && second.valid).toBe(true);
    expect(first.digest.equals(Buffer.from(HASH, "hex"))).toBe(true);
    expect(second.digest.equals(Buffer.from("cd".repeat(32), "hex"))).toBe(true);
  });

  it("devuelve el certificado en base64 tal cual para pedir el hash", async () => {
    const signer = await prepare();
    expect(Buffer.from(signer.certificatePemBase64, "base64").toString("utf8")).toBe(fx.certificatePem);
  });

  it("con un .pem combinado (llave + certificado) solo viaja el certificado, nunca la llave", async () => {
    const signer = await prepare({ certificatePem: `${fx.plain}\n${fx.certificatePem}` });
    const sent = Buffer.from(signer.certificatePemBase64, "base64").toString("utf8");
    expect(sent).not.toMatch(/PRIVATE KEY/);
    expect(sent).toMatch(/BEGIN CERTIFICATE/);
  });

  it("un hash inválido se rechaza al firmar", async () => {
    const signer = await prepare();
    expect(() => signer.signHash("ab".repeat(20))).toThrow(/hash/i);
  });
});
