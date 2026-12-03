/**
 * Firma multilateral EN EL NAVEGADOR: abre la llave del firmante, comprueba que corresponde al certificado y firma
 * el hash que dictó el servicio, y devuelve el PKCS#7 desprendido (RFC 5652) en base64. La llave y la contraseña
 * nunca salen de aquí: al BFF solo viaja el PKCS#7.
 *
 * Se separa en dos pasos para validar ANTES de pedir nada al servidor: `prepareMultilateralSigner` abre y valida la
 * llave y el certificado; `signHash` firma el hash cuando ya se tiene (y se puede repetir con otro hash si hay que
 * reintentar). `node-forge` se carga con `import()` solo al firmar (pesa bastante y casi nadie lo necesita).
 * Los errores son mensajes fijos en español: nunca repiten la contraseña ni el contenido de la llave.
 */
import type forge from "node-forge";

export interface PrepareInput {
  /** Certificado PÚBLICO en PEM (el primero si vienen varios). */
  certificatePem: string;
  /** Llave privada en PEM: PKCS#8 o PKCS#1, cifrada o no. */
  privateKeyPem: string;
  /** Contraseña de la llave; vacía si no está cifrada. */
  password: string;
  /** Hora con la que se valida la vigencia; por defecto, ahora. */
  now?: Date;
}

export interface SignHashInput extends PrepareInput {
  /** Hash (SHA-256) que dictó el servicio, en hexadecimal (64 caracteres). */
  hashHex: string;
}

export interface MultilateralSigner {
  /** El certificado PEM tal cual, en base64: lo único que se manda a `multilateral/begin`. */
  certificatePemBase64: string;
  /** Firma el hash y devuelve el PKCS#7 desprendido en base64. */
  signHash(hashHex: string, now?: Date): string;
}

const MAX_PEM_CHARS = 16_384;
const HEX_SHA256 = /^[0-9a-fA-F]{64}$/;

const OID = {
  signedData: "1.2.840.113549.1.7.2",
  data: "1.2.840.113549.1.7.1",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
  sha256: "2.16.840.1.101.3.4.2.1",
  rsa: "1.2.840.113549.1.1.1",
};

export async function prepareMultilateralSigner(input: PrepareInput): Promise<MultilateralSigner> {
  if (input.certificatePem.length > MAX_PEM_CHARS || input.privateKeyPem.length > MAX_PEM_CHARS) {
    throw new Error("El certificado o la llave exceden el tamaño permitido.");
  }

  const forge = (await import("node-forge")).default;
  const { asn1, pki } = forge;
  const now = input.now ?? new Date();

  // --- Certificado: el primero del PEM, tal cual (se conservan los bytes DER originales). ---
  let certificate: forge.pki.Certificate;
  let certificateDer: string;
  try {
    const block = forge.pem.decode(input.certificatePem).find((m) => m.type === "CERTIFICATE");
    if (!block) throw new Error("sin certificado");
    certificateDer = block.body;
    certificate = pki.certificateFromAsn1(asn1.fromDer(certificateDer));
  } catch {
    throw new Error("El certificado no es válido: debe estar en formato PEM y ser RSA.");
  }
  if (now < certificate.validity.notBefore) throw new Error("El certificado todavía no es vigente.");
  if (now > certificate.validity.notAfter) throw new Error("El certificado está vencido.");

  // --- Llave: PKCS#8 o PKCS#1, cifrada o no. Cualquier fallo es un mensaje fijo. ---
  let key: forge.pki.rsa.PrivateKey | null = null;
  try {
    const pem = input.privateKeyPem.trim();
    const encrypted = /BEGIN ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/.test(pem);
    // OpenSSL deriva la clave de la contraseña en UTF-8; forge usa el texto tal cual (un carácter = un byte), así que
    // una contraseña con ñ o acentos no abriría la llave si no se codifica antes.
    key = encrypted
      ? pki.decryptRsaPrivateKey(pem, forge.util.encodeUtf8(input.password))
      : (pki.privateKeyFromPem(pem) as forge.pki.rsa.PrivateKey);
  } catch {
    key = null;
  }
  if (!key) throw new Error("No se pudo abrir la llave: revisa el archivo, la contraseña y que sea RSA.");
  const privateKey = key;

  const publicKey = certificate.publicKey as forge.pki.rsa.PublicKey;
  if (publicKey.n.compareTo(privateKey.n) !== 0 || publicKey.e.compareTo(privateKey.e) !== 0) {
    throw new Error("La llave privada no corresponde al certificado.");
  }

  type Node = forge.asn1.Asn1;
  const { Class, Type } = asn1;
  const oid = (v: string): Node => asn1.create(Class.UNIVERSAL, Type.OID, false, asn1.oidToDer(v).getBytes());
  const seq = (c: Node[]): Node => asn1.create(Class.UNIVERSAL, Type.SEQUENCE, true, c);
  const set = (c: Node[]): Node => asn1.create(Class.UNIVERSAL, Type.SET, true, c);
  const nul = (): Node => asn1.create(Class.UNIVERSAL, Type.NULL, false, "");
  const int = (n: number): Node => asn1.create(Class.UNIVERSAL, Type.INTEGER, false, asn1.integerToDer(n).getBytes());
  const octets = (b: string): Node => asn1.create(Class.UNIVERSAL, Type.OCTETSTRING, false, b);
  const tagged = (tag: number, c: Node[]): Node => asn1.create(Class.CONTEXT_SPECIFIC, tag, true, c);
  const attribute = (t: string, v: Node): Node => seq([oid(t), set([v])]);
  const der = (n: Node): string => asn1.toDer(n).getBytes();
  const algorithm = (id: string): Node => seq([oid(id), nul()]);

  // Emisor y serial tal como están codificados en el certificado original.
  const tbs = (asn1.fromDer(certificateDer).value as Node[])[0]!.value as Node[];
  const offset = tbs[0]!.tagClass === Class.CONTEXT_SPECIFIC && tbs[0]!.type === 0 ? 1 : 0;

  return {
    // Solo el bloque CERTIFICATE: un .pem combinado (llave + certificado) nunca debe viajar completo al BFF.
    certificatePemBase64: forge.util.encode64(forge.pem.encode({ type: "CERTIFICATE", body: certificateDer })),

    signHash(hashHex: string, signedAt: Date = new Date()): string {
      if (!HEX_SHA256.test(hashHex)) throw new Error("El hash a firmar no es válido.");

      // PKCS#7 desprendido cuyo messageDigest es EXACTAMENTE el hash dado. Orden DER de un SET OF: por codificación.
      const attrs = [
        attribute(OID.contentType, oid(OID.data)),
        attribute(OID.signingTime, asn1.create(Class.UNIVERSAL, Type.UTCTIME, false, asn1.dateToUtcTime(signedAt))),
        attribute(OID.messageDigest, octets(forge.util.hexToBytes(hashHex.toLowerCase()))),
      ].sort((a, b) => (der(a) < der(b) ? -1 : der(a) > der(b) ? 1 : 0));

      // La firma cubre el DER de los atributos como SET (RFC 5652 §5.4).
      const md = forge.md.sha256.create();
      md.update(der(set(attrs)));
      const signature = privateKey.sign(md);

      const signerInfo = seq([
        int(1),
        seq([tbs[offset + 2]!, tbs[offset]!]),
        algorithm(OID.sha256),
        tagged(0, attrs),
        algorithm(OID.rsa),
        octets(signature),
      ]);
      const signedData = seq([
        int(1),
        set([algorithm(OID.sha256)]),
        seq([oid(OID.data)]),
        tagged(0, [asn1.fromDer(certificateDer)]),
        set([signerInfo]),
      ]);
      return forge.util.encode64(der(seq([oid(OID.signedData), tagged(0, [signedData])])));
    },
  };
}

/** Conveniencia: abre y valida la llave y firma un hash ya conocido. */
export async function signMultilateralHash(input: SignHashInput): Promise<string> {
  const signer = await prepareMultilateralSigner(input);
  return signer.signHash(input.hashHex, input.now);
}
