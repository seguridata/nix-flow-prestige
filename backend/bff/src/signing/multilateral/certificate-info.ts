import { X509Certificate } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';

export interface CertificateInfo {
  certificateDer: Buffer;
  serialNumber: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
}

const MAX_PEM_CHARS = 16_384;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

/** Mensaje fijo: nunca incluye el contenido recibido ni el texto de la excepción original. */
const invalid = (message: string) => new BadRequestException({ error: 'INVALID_CERTIFICATE', message });
const oneLine = (dn: string) => dn.split('\n').join(', ');

/**
 * Certificado PÚBLICO del firmante (la llave nunca llega al BFF). Solo PEM, el primero si vienen varios, vigente y
 * con llave pública RSA (el PKCS#7 declara `rsaEncryption` + SHA-256).
 */
export function parseCertificate(pem: string, now: Date = new Date()): CertificateInfo {
  if (pem.length > MAX_PEM_CHARS) throw invalid('El certificado excede el tamaño permitido');
  const block = CERTIFICATE_BLOCK.exec(pem)?.[0];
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
  if (certificate.publicKey.asymmetricKeyType !== 'rsa') throw invalid('El certificado debe tener una llave RSA');

  return {
    certificateDer: certificate.raw,
    serialNumber: certificate.serialNumber,
    subject: oneLine(certificate.subject),
    issuer: oneLine(certificate.issuer),
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
  };
}
