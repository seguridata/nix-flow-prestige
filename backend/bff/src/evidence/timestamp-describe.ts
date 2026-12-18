import { X509Certificate } from 'node:crypto';
import forge from 'node-forge';
import { parseTimestampToken } from '../signing/tsa/rfc3161';

/** Lo que una persona necesita leer de un sello RFC 3161 o de una constancia NOM-151 (que es un sello con política NOM). */
export interface TimestampDescription {
  serialNumber: string;
  genTime: string;
  policy: string;
  hashAlgorithm: string;
  hashedMessage: string;
  /** Quien firmó el sello (CN y O del certificado de la TSA), si el token trae su certificado. */
  tsa?: string;
  /** Emisor del certificado de la TSA (la AC), si el token lo trae. */
  tsaIssuer?: string;
  tsaCertificateSerial?: string;
}

const HASH_NAMES: Record<string, string> = {
  '1.3.14.3.2.26': 'SHA-1',
  '2.16.840.1.101.3.4.2.1': 'SHA-256',
  '2.16.840.1.101.3.4.2.2': 'SHA-384',
  '2.16.840.1.101.3.4.2.3': 'SHA-512',
};

/** «CN=Foo, O=Bar» → «Foo · Bar»; si no hay CN ni O, el nombre completo. */
export function readableName(dn: string): string {
  const pick = (key: string) => dn.split('\n').map((l) => l.trim()).find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
  const parts = [pick('CN'), pick('O')].filter((v, i, all): v is string => !!v && all.indexOf(v) === i);
  return parts.length ? parts.join(' · ') : dn.replace(/\n/g, ', ');
}

/**
 * `TimeStampResp ::= SEQUENCE { status, timeStampToken }` o el `ContentInfo` del token directamente: devuelve el token.
 * Las constancias NOM-151 se guardan como TimeStampResp; los sellos del manifiesto, como token.
 */
export function tokenFromResponseOrToken(der: Buffer): Buffer {
  const root = forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary')));
  const parts = root.value as forge.asn1.Asn1[];
  const first = parts[0];
  // ContentInfo empieza con el OID id-signedData; TimeStampResp, con la secuencia PKIStatusInfo.
  if (first && first.type === forge.asn1.Type.OID) return der;
  if (!parts[1]) throw new Error('La respuesta no trae token de sello');
  return Buffer.from(forge.asn1.toDer(parts[1]).getBytes(), 'binary');
}

/** Certificados que trae el SignedData del token (`certificates [0] IMPLICIT`). */
function tokenCertificates(token: Buffer): X509Certificate[] {
  const root = forge.asn1.fromDer(forge.util.createBuffer(token.toString('binary')));
  const signedData = ((root.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0].value as forge.asn1.Asn1[];
  const certSet = signedData.find((n) => n.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && n.type === 0);
  if (!certSet) return [];
  const out: X509Certificate[] = [];
  for (const node of certSet.value as forge.asn1.Asn1[]) {
    try {
      out.push(new X509Certificate(Buffer.from(forge.asn1.toDer(node).getBytes(), 'binary')));
    } catch {
      // Un certificado que no se puede leer no impide describir el sello.
    }
  }
  return out;
}

/** Describe un sello RFC 3161 (token o TimeStampResp) para el certificado de evidencia. Lanza si no se puede leer. */
export function describeTimestamp(der: Buffer): TimestampDescription {
  const token = tokenFromResponseOrToken(der);
  const info = parseTimestampToken(token);
  const certs = tokenCertificates(token);
  const signer = certs.find((c) => !c.ca) ?? certs[0];
  return {
    serialNumber: info.serialNumber,
    genTime: info.genTime,
    policy: info.policy,
    hashAlgorithm: HASH_NAMES[info.hashAlgorithmOid] ?? info.hashAlgorithmOid,
    hashedMessage: info.hashedMessage.toString('hex'),
    ...(signer
      ? { tsa: readableName(signer.subject), tsaIssuer: readableName(signer.issuer), tsaCertificateSerial: signer.serialNumber.toLowerCase() }
      : {}),
  };
}
