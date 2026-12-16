/**
 * Material de la firma avanzada: certificado y llave ya normalizados a PEM (aunque se carguen el .cer y el .key del
 * SAT en DER) y la contraseña de la llave.
 */
export interface MultilateralMaterial {
  certificatePem: string;
  privateKeyPem: string;
  password: string;
}

/** Estado inicial (y de limpieza): congelado para que nadie lo mute por accidente. */
export const EMPTY_MATERIAL: Readonly<MultilateralMaterial> = Object.freeze({
  certificatePem: "",
  privateKeyPem: "",
  password: "",
});

/** ¿La llave está cifrada? PKCS#8 (`ENCRYPTED PRIVATE KEY`) o PEM clásico (`Proc-Type: 4,ENCRYPTED`). */
export function needsPassword(privateKeyPem: string): boolean {
  return /BEGIN ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/.test(privateKeyPem);
}

/** Certificado y llave cargados, y contraseña si la llave está cifrada. */
export function isMaterialReady(material: MultilateralMaterial): boolean {
  if (!material.certificatePem || !material.privateKeyPem) return false;
  return !needsPassword(material.privateKeyPem) || material.password.length > 0;
}

/** Tope por archivo: un .cer o .key del SAT pesa 1–2 KB; un PEM, algo más. Mismo tope que el BFF (16 KB). */
export const MAX_PEM_BYTES = 16 * 1024;

function readBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer().then((b) => new Uint8Array(b));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/** Texto PEM a partir de bytes DER, en líneas de 64 caracteres como lo escribe OpenSSL. */
export function derToPem(der: Uint8Array, label: string): string {
  let binary = "";
  for (const b of der) binary += String.fromCharCode(b);
  const body = btoa(binary).match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

/**
 * Lee la cabecera DER (etiqueta y longitud) en `offset`. Devuelve dónde empieza el contenido y dónde termina el
 * elemento, o `null` si no es DER bien formado dentro de los bytes disponibles.
 */
function derHeader(bytes: Uint8Array, offset: number): { tag: number; start: number; end: number } | null {
  if (offset + 2 > bytes.length) return null;
  const tag = bytes[offset]!;
  let length = bytes[offset + 1]!;
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 3 || start + count > bytes.length) return null;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[start + i]!;
    start += count;
  }
  const end = start + length;
  return end > bytes.length ? null : { tag, start, end };
}

const SEQUENCE = 0x30;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OCTET_STRING = 0x04;

/**
 * Etiquetas de los hijos directos del SEQUENCE que ocupa TODO el archivo (así vienen el .cer y el .key del SAT), o
 * `null` si el archivo no es eso o está truncado.
 */
function topLevelTags(bytes: Uint8Array): number[] | null {
  const outer = derHeader(bytes, 0);
  if (!outer || outer.tag !== SEQUENCE || outer.end !== bytes.length) return null;
  const tags: number[] = [];
  for (let at = outer.start; at < outer.end; ) {
    const child = derHeader(bytes, at);
    if (!child || child.end > outer.end) return null;
    tags.push(child.tag);
    at = child.end;
  }
  return tags;
}

/** X.509: SEQUENCE { tbsCertificate SEQUENCE, signatureAlgorithm SEQUENCE, signature BIT STRING }. */
function isCertificateDer(bytes: Uint8Array): boolean {
  const tags = topLevelTags(bytes);
  return tags?.length === 3 && tags[0] === SEQUENCE && tags[1] === SEQUENCE && tags[2] === BIT_STRING;
}

/** Etiqueta PEM de una llave en DER según su estructura, o `null` si no parece una llave. */
function keyLabel(bytes: Uint8Array): string | null {
  const tags = topLevelTags(bytes);
  if (!tags) return null;
  // EncryptedPrivateKeyInfo (PKCS#8 cifrado, el .key del SAT): SEQUENCE { algoritmo SEQUENCE, OCTET STRING }.
  if (tags.length === 2 && tags[0] === SEQUENCE && tags[1] === OCTET_STRING) return "ENCRYPTED PRIVATE KEY";
  // PrivateKeyInfo (PKCS#8 sin cifrar): INTEGER versión, SEQUENCE algoritmo, OCTET STRING llave, [atributos].
  if (tags.length >= 3 && tags[0] === INTEGER && tags[1] === SEQUENCE && tags[2] === OCTET_STRING) return "PRIVATE KEY";
  // RSAPrivateKey (PKCS#1): versión y ocho enteros.
  if (tags.length >= 9 && tags.slice(0, 9).every((t) => t === INTEGER)) return "RSA PRIVATE KEY";
  return null;
}

function isPemText(bytes: Uint8Array): string | null {
  const text = new TextDecoder().decode(bytes);
  return text.trimStart().startsWith("-----BEGIN") ? text : null;
}

async function readLimited(file: File): Promise<Uint8Array> {
  if (file.size > MAX_PEM_BYTES) throw new Error("El archivo excede el tamaño permitido (16 KB).");
  return readBytes(file);
}

/**
 * Lee el certificado: el .cer del SAT (X.509 en DER) o un PEM. Lo devuelve siempre en PEM. Todo ocurre en el
 * navegador; la validación criptográfica completa la hace `prepareMultilateralSigner` al firmar.
 */
export async function readCertificateFile(file: File): Promise<string> {
  const bytes = await readLimited(file);
  const pem = isPemText(bytes);
  if (pem !== null) {
    if (!/-----BEGIN CERTIFICATE-----/.test(pem)) throw new Error("El archivo PEM no contiene un certificado.");
    return pem;
  }
  if (!isCertificateDer(bytes)) {
    throw new Error("El archivo no es un certificado: usa el .cer de tu e.firma (o un PEM).");
  }
  return derToPem(bytes, "CERTIFICATE");
}

/**
 * Lee la llave privada: el .key del SAT (PKCS#8 cifrado en DER) o un PEM. La devuelve en PEM, sin descifrarla: la
 * contraseña se aplica solo al firmar, en el navegador. La llave nunca se manda al servidor.
 */
export async function readPrivateKeyFile(file: File): Promise<string> {
  const bytes = await readLimited(file);
  const pem = isPemText(bytes);
  if (pem !== null) {
    if (!/PRIVATE KEY-----/.test(pem)) throw new Error("El archivo PEM no contiene una llave privada.");
    return pem;
  }
  const label = keyLabel(bytes);
  if (!label) throw new Error("El archivo no es una llave privada: usa el .key de tu e.firma (o un PEM).");
  return derToPem(bytes, label);
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
}
