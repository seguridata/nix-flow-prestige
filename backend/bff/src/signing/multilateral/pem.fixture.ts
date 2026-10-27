import { generateKeyPairSync } from 'node:crypto';
import forge from 'node-forge';

/** Solo para pruebas: se excluye del build en `tsconfig.json`. */
export const FIXTURE_PASSWORD = 'contraseña-secreta-de-prueba';

export interface PemFixture {
  certificatePem: string;
  privateKeyPem: string;
  encryptedKeyPem: string;
}

/** Certificado autofirmado de prueba; la llave se genera con `node:crypto` y el certificado con forge. */
export function makePemFixture(opts: { notBefore?: Date; notAfter?: Date; cn?: string } = {}): PemFixture {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const encryptedKeyPem = privateKey
    .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: FIXTURE_PASSWORD })
    .toString();

  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }).toString());
  cert.serialNumber = '01a2b3c4d5';
  cert.validity.notBefore = opts.notBefore ?? new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = opts.notAfter ?? new Date(Date.now() + 365 * 86_400_000);
  const attrs = [{ name: 'commonName', value: opts.cn ?? 'Firmante de Prueba' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(forge.pki.privateKeyFromPem(privateKeyPem), forge.md.sha256.create());
  return { certificatePem: forge.pki.certificateToPem(cert), privateKeyPem, encryptedKeyPem };
}
