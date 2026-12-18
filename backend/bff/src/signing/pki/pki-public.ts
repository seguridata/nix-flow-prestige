import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OcspResponderKey } from '../revocation/ocsp-responder';

/** CA del certificado del firmante (larga vida). */
export const SIGNER_CA_DIR = () => join(process.env.PKI_DIR ?? join(process.cwd(), 'pki'), 'ca');
/** CA del certificado de un solo uso (por defecto la misma). */
export const ONE_TIME_CA_DIR = () => process.env.ONE_TIME_CERT_CA_DIR?.trim() || SIGNER_CA_DIR();

/**
 * URL públicas de la PKI que se escriben en la extensión AIA de cada certificado emitido. Salen de `PKI_PUBLIC_URL`
 * (la URL pública del BFF, p. ej. https://api.ejemplo.com o https://web.ejemplo.com/api/bff). Sin ella no se publica
 * AIA: los certificados salen como antes y la evidencia dice que no hay OCSP, en lugar de apuntar a un servicio que no
 * existe.
 */
export function pkiPublicUrls(which: 'firma' | 'unico'): { ocspUrl?: string; caIssuersUrl?: string } {
  const base = process.env.PKI_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (!base) return {};
  return { ocspUrl: `${base}/pki/ocsp`, caIssuersUrl: `${base}/pki/${which === 'unico' ? 'ca-unico' : 'ca'}.der` };
}

function keyFrom(dir: string): OcspResponderKey | null {
  const cert = join(dir, 'intermediate.cert.pem');
  const key = join(dir, 'intermediate.key.pem');
  if (!existsSync(cert) || !existsSync(key)) return null;
  return { issuerCertPem: readFileSync(cert, 'utf8'), issuerKeyPem: readFileSync(key, 'utf8') };
}

/** AC emisoras que atiende el OCSP propio (sin repetir si las dos rutas son la misma). */
export function responderKeys(): OcspResponderKey[] {
  const dirs = [...new Set([SIGNER_CA_DIR(), ONE_TIME_CA_DIR()])];
  return dirs.map(keyFrom).filter((k): k is OcspResponderKey => !!k);
}

/** Certificado de la AC emisora en DER (para la URL «CA Issuers»). */
export function issuerDer(which: 'firma' | 'unico'): Buffer | null {
  const p = join(which === 'unico' ? ONE_TIME_CA_DIR() : SIGNER_CA_DIR(), 'intermediate.cert.pem');
  if (!existsSync(p)) return null;
  const pem = readFileSync(p, 'utf8');
  return Buffer.from(pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, ''), 'base64');
}
