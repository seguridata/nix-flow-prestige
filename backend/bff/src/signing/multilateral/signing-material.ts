import { type KeyObject, X509Certificate, createPrivateKey, sign } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';

export interface SigningMaterialInput {
  certificatePem: string;
  privateKeyPem: string;
  password?: string;
}

/**
 * Material de firma ya validado. No expone la llave privada ni la contraseña:
 * la llave vive en la clausura de `signSha256` y se descarta con el objeto.
 */
export interface SigningMaterial {
  certificateDer: Buffer;
  serialNumber: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  signSha256(data: Buffer): Buffer;
}

const MAX_PEM_CHARS = 16_384;
const MAX_PASSWORD_CHARS = 256;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

/** Mensaje fijo: nunca incluye la llave, la contraseña ni el texto de la excepción original. */
function invalid(message: string): BadRequestException {
  return new BadRequestException({ error: 'INVALID_SIGNING_MATERIAL', message });
}

const oneLine = (dn: string) => dn.split('\n').join(', ');

/**
 * El PKCS#7 declara `rsaEncryption` + SHA-256: una llave EC o RSA-PSS firmaría con otro algoritmo y el
 * servicio rechazaría la firma cuando el proceso remoto ya existe. Se rechaza antes de tocar el servicio.
 */
export function assertRsaKey(key: KeyObject): void {
  if (key.asymmetricKeyType !== 'rsa') throw invalid('La llave privada debe ser RSA');
}

export function parseSigningMaterial(input: SigningMaterialInput, now: Date = new Date()): SigningMaterial {
  const { certificatePem, privateKeyPem, password } = input;
  if (certificatePem.length > MAX_PEM_CHARS || privateKeyPem.length > MAX_PEM_CHARS || (password?.length ?? 0) > MAX_PASSWORD_CHARS) {
    throw invalid('El certificado o la llave exceden el tamaño permitido');
  }

  // Solo el primer certificado del PEM; un DER sin cabecera no coincide.
  const block = CERTIFICATE_BLOCK.exec(certificatePem)?.[0];
  if (!block) throw invalid('El certificado debe estar en formato PEM');

  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(block);
  } catch {
    throw invalid('El certificado no es válido');
  }

  const notBefore = new Date(certificate.validFrom);
  const notAfter = new Date(certificate.validTo);
  if (now < notBefore) throw invalid('El certificado todavía no es vigente');
  if (now > notAfter) throw invalid('El certificado está vencido');

  let key;
  try {
    key = createPrivateKey({ key: privateKeyPem, format: 'pem', passphrase: password });
  } catch {
    throw invalid('No se pudo abrir la llave privada: revisa el archivo y la contraseña');
  }
  assertRsaKey(key);
  if (!certificate.checkPrivateKey(key)) throw invalid('La llave privada no corresponde al certificado');

  return {
    certificateDer: certificate.raw,
    serialNumber: certificate.serialNumber,
    subject: oneLine(certificate.subject),
    issuer: oneLine(certificate.issuer),
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
    signSha256: (data) => sign('sha256', data, key),
  };
}
