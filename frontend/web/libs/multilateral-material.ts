/** Material de firma de la firma multilateral: certificado y llave en PEM, y la contraseña de la llave. */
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

/** Mismo tope que el BFF (16 KB de PEM). */
export const MAX_PEM_BYTES = 16 * 1024;

function readText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

/** Lee un archivo PEM; rechaza lo que no lo es (por ejemplo un .cer en DER) o excede el tope. */
export async function readPemFile(file: File): Promise<string> {
  if (file.size > MAX_PEM_BYTES) throw new Error("El archivo excede el tamaño permitido (16 KB).");
  const text = await readText(file);
  if (!text.trimStart().startsWith("-----BEGIN")) {
    throw new Error("El archivo debe estar en formato PEM (texto que empieza con -----BEGIN).");
  }
  return text;
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
}

/** Campos del DTO `SignActionDto` del BFF: certificado y llave en base64, contraseña tal cual. */
export function buildMultilateralFields(material: MultilateralMaterial) {
  return {
    multilateralCertificate: toBase64(material.certificatePem),
    multilateralPrivateKey: toBase64(material.privateKeyPem),
    multilateralPassword: material.password,
  };
}
