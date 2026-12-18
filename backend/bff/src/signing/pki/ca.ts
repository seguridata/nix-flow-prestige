import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import forge from 'node-forge';

/**
 * CA X.509 interna del proyecto: raíz autofirmada + intermedia. La firma
 * DIGITAL usa un certificado hoja emitido por la intermedia. Sustituible por
 * el PKI de SeguriData vía el puerto `KeyCustodian` (PKCS#11).
 *
 * Todo el material vive bajo `PKI_DIR` (por defecto `backend/bff/pki/`), que
 * está en `.gitignore`. Nunca se versiona.
 */

export interface CaChain {
  rootCert: forge.pki.Certificate;
  intermediateCert: forge.pki.Certificate;
  intermediateKey: forge.pki.rsa.PrivateKey;
  rootCertPem: string;
  intermediateCertPem: string;
}

const YEAR = 365 * 24 * 3600 * 1000;

function attrs(cn: string, ou: string) {
  return [
    { name: 'commonName', value: cn },
    { name: 'organizationName', value: 'SeguriData' },
    { name: 'organizationalUnitName', value: ou },
    { name: 'countryName', value: 'MX' },
  ];
}

/**
 * Serie aleatoria de 128 bits, siempre POSITIVA (RFC 5280 §4.1.2.2): forge escribe el hex tal cual en el INTEGER, así
 * que un primer byte ≥ 0x80 daría una serie negativa que OpenSSL, Node y los servicios OCSP leen distinto.
 */
function serial(): string {
  const bytes = forge.random.getBytesSync(16);
  const first = (bytes.charCodeAt(0) & 0x7f) || 0x01;
  return forge.util.bytesToHex(String.fromCharCode(first) + bytes.slice(1));
}

/** Genera raíz + intermedia bajo `dir` si no existen. Idempotente. */
export function ensureCaChain(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const paths = {
    rootKey: join(dir, 'root.key.pem'),
    rootCert: join(dir, 'root.cert.pem'),
    intKey: join(dir, 'intermediate.key.pem'),
    intCert: join(dir, 'intermediate.cert.pem'),
  };
  if (Object.values(paths).every((p) => existsSync(p))) return;

  // --- Raíz ---
  const rootKeys = forge.pki.rsa.generateKeyPair(4096);
  const root = forge.pki.createCertificate();
  root.publicKey = rootKeys.publicKey;
  root.serialNumber = serial();
  root.validity.notBefore = new Date(Date.now() - 3600_000);
  root.validity.notAfter = new Date(Date.now() + 15 * YEAR);
  root.setSubject(attrs('Prestige Root CA', 'PKI'));
  root.setIssuer(attrs('Prestige Root CA', 'PKI'));
  root.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  root.sign(rootKeys.privateKey, forge.md.sha384.create());

  // --- Intermedia ---
  const intKeys = forge.pki.rsa.generateKeyPair(3072);
  const inter = forge.pki.createCertificate();
  inter.publicKey = intKeys.publicKey;
  inter.serialNumber = serial();
  inter.validity.notBefore = new Date(Date.now() - 3600_000);
  inter.validity.notAfter = new Date(Date.now() + 8 * YEAR);
  inter.setSubject(attrs('Prestige Issuing CA', 'PKI'));
  inter.setIssuer(root.subject.attributes);
  inter.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  inter.sign(rootKeys.privateKey, forge.md.sha384.create());

  writeFileSync(paths.rootKey, forge.pki.privateKeyToPem(rootKeys.privateKey), { mode: 0o600 });
  writeFileSync(paths.rootCert, forge.pki.certificateToPem(root));
  writeFileSync(paths.intKey, forge.pki.privateKeyToPem(intKeys.privateKey), { mode: 0o600 });
  writeFileSync(paths.intCert, forge.pki.certificateToPem(inter));
}

export function loadCaChain(dir: string): CaChain {
  const rootCertPem = readFileSync(join(dir, 'root.cert.pem'), 'utf8');
  const intermediateCertPem = readFileSync(join(dir, 'intermediate.cert.pem'), 'utf8');
  const intermediateKeyPem = readFileSync(join(dir, 'intermediate.key.pem'), 'utf8');
  return {
    rootCert: forge.pki.certificateFromPem(rootCertPem),
    intermediateCert: forge.pki.certificateFromPem(intermediateCertPem),
    intermediateKey: forge.pki.privateKeyFromPem(intermediateKeyPem) as forge.pki.rsa.PrivateKey,
    rootCertPem,
    intermediateCertPem,
  };
}

export interface IssuedLeaf {
  keyPem: string;
  certPem: string;
  cert: forge.pki.Certificate;
}

/** Emite un certificado de firma (no repudio) para un firmante. */
export function issueLeaf(
  ca: CaChain,
  params: {
    signerId: string;
    commonName: string;
    email?: string;
    validityDays?: number;
    /** Validez exacta en ms (certificado de un solo uso); si viene, gana sobre `validityDays`. */
    validityMs?: number;
    organizationalUnit?: string;
    /** URL del servicio OCSP y del certificado de la AC emisora: van en la extensión AIA (RFC 5280 §4.2.2.1). */
    ocspUrl?: string;
    caIssuersUrl?: string;
  },
): IssuedLeaf {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serial();
  // Un certificado de un solo uso tolera solo 1 min de desfase de reloj hacia atrás; los de larga vida, 1 h.
  cert.validity.notBefore = new Date(Date.now() - (params.validityMs ? 60_000 : 3600_000));
  cert.validity.notAfter = new Date(
    Date.now() + (params.validityMs ?? (params.validityDays ?? 3 * 365) * 24 * 3600 * 1000),
  );
  cert.setSubject([
    { name: 'commonName', value: params.commonName },
    { name: 'organizationName', value: 'SeguriData' },
    { name: 'organizationalUnitName', value: params.organizationalUnit ?? 'Prestige Firmantes' },
    { name: 'countryName', value: 'MX' },
    ...(params.email ? [{ name: 'emailAddress', value: params.email }] : []),
  ]);
  cert.setIssuer(ca.intermediateCert.subject.attributes);
  const extensions: Record<string, unknown>[] = [
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true },
    { name: 'extKeyUsage', emailProtection: true, clientAuth: true },
    { name: 'subjectKeyIdentifier' },
  ];
  if (params.email) {
    extensions.push({ name: 'subjectAltName', altNames: [{ type: 1, value: params.email }] });
  }
  const aia = authorityInfoAccessExtension(params.ocspUrl, params.caIssuersUrl);
  if (aia) extensions.push(aia);
  cert.setExtensions(extensions);
  cert.sign(ca.intermediateKey, forge.md.sha256.create());
  return { keyPem: forge.pki.privateKeyToPem(keys.privateKey), certPem: forge.pki.certificateToPem(cert), cert };
}

const OID_AIA = '1.3.6.1.5.5.7.1.1';
const OID_AD_OCSP = '1.3.6.1.5.5.7.48.1';
const OID_AD_CA_ISSUERS = '1.3.6.1.5.5.7.48.2';

/** AuthorityInfoAccessSyntax con un AccessDescription por URL (GeneralName uniformResourceIdentifier = [6] IA5String). */
function authorityInfoAccessExtension(ocspUrl?: string, caIssuersUrl?: string): Record<string, unknown> | null {
  const { asn1 } = forge;
  const access = (oid: string, url: string) =>
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(oid).getBytes()),
      asn1.create(asn1.Class.CONTEXT_SPECIFIC, 6, false, url),
    ]);
  const items = [
    ...(ocspUrl ? [access(OID_AD_OCSP, ocspUrl)] : []),
    ...(caIssuersUrl ? [access(OID_AD_CA_ISSUERS, caIssuersUrl)] : []),
  ];
  if (!items.length) return null;
  return { id: OID_AIA, critical: false, value: asn1.toDer(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, items)).getBytes() };
}

/** Empaqueta llave + cadena en un PKCS#12 (DER) cifrado con `passphrase`. Los P12 nuevos usan AES-256; los 3DES existentes se siguen leyendo. */
export function buildP12(leaf: IssuedLeaf, ca: CaChain, passphrase: string): Buffer {
  const key = forge.pki.privateKeyFromPem(leaf.keyPem);
  const asn1 = forge.pkcs12.toPkcs12Asn1(key, [leaf.cert, ca.intermediateCert, ca.rootCert], passphrase, {
    algorithm: 'aes256',
    friendlyName: 'Prestige Signer',
  });
  return Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary');
}

/** Resumen público de un certificado (lo que va a la evidencia). */
export function describeCert(cert: forge.pki.Certificate) {
  const name = (o: forge.pki.Certificate['subject']) =>
    o.attributes.map((a) => `${a.shortName ?? a.name}=${a.value}`).join(', ');
  return {
    serialNumber: cert.serialNumber,
    subject: name(cert.subject),
    issuer: name(cert.issuer),
    notBefore: cert.validity.notBefore.toISOString(),
    notAfter: cert.validity.notAfter.toISOString(),
  };
}
