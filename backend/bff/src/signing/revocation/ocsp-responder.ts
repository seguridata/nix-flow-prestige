import { createHash, createPrivateKey, sign as cryptoSign, X509Certificate } from 'node:crypto';
import forge from 'node-forge';

/**
 * Servicio OCSP (RFC 6960) de la CA interna. Responde con la firma de la propia AC emisora (sin certificado delegado),
 * así que cualquier cliente que confíe en la AC acepta la respuesta. Solo afirma «vigente» de lo que está en el
 * registro de emitidos; lo demás es «desconocido». Repite el nonce de la petición.
 */

export type CertStatusRecord =
  | { status: 'good' }
  | { status: 'revoked'; revokedAt: Date; reason?: number | null }
  | { status: 'unknown' };

export interface OcspResponderKey {
  /** Certificado de la AC emisora (PEM). */
  issuerCertPem: string;
  /** Llave privada de la AC emisora (PEM). */
  issuerKeyPem: string;
}

/** Validez que se anuncia en cada respuesta (nextUpdate). */
export const OCSP_VALIDITY_MS = 60 * 60 * 1000;

const OID = {
  sha1: '1.3.14.3.2.26',
  sha256: '2.16.840.1.101.3.4.2.1',
  basicResponse: '1.3.6.1.5.5.7.48.1.1',
  nonce: '1.3.6.1.5.5.7.48.1.2',
  sha256WithRsa: '1.2.840.113549.1.1.11',
};
const HASH_BY_OID: Record<string, string> = { [OID.sha1]: 'sha1', [OID.sha256]: 'sha256' };

/** OCSPResponseStatus sin cuerpo (RFC 6960 §4.2.1). */
export const OCSP_STATUS = { malformedRequest: 1, internalError: 2, unauthorized: 6 } as const;

const { asn1 } = forge;
type Asn1 = forge.asn1.Asn1;
const der = (node: Asn1): Buffer => Buffer.from(asn1.toDer(node).getBytes(), 'binary');
const parse = (bytes: Buffer): Asn1 => asn1.fromDer(forge.util.createBuffer(bytes.toString('binary')));
const kids = (node: Asn1): Asn1[] => node.value as Asn1[];
const seq = (items: Asn1[]) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, items);
const oid = (id: string) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(id).getBytes());
const octets = (b: Buffer) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, b.toString('binary'));
const ctx = (tag: number, items: Asn1[]) => asn1.create(asn1.Class.CONTEXT_SPECIFIC, tag, true, items);
const gtime = (d: Date) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.GENERALIZEDTIME, false, asn1.dateToGeneralizedTime(d));

function tlvContent(tlv: Buffer): Buffer {
  const len = tlv[1];
  return tlv.subarray(len < 0x80 ? 2 : 2 + (len & 0x7f));
}

/** Respuesta sin cuerpo (petición mal formada, error interno…). */
export function ocspErrorResponse(status: number): Buffer {
  return der(seq([asn1.create(asn1.Class.UNIVERSAL, asn1.Type.ENUMERATED, false, String.fromCharCode(status))]));
}

/** Serie de un INTEGER DER → hex minúsculas sin ceros a la izquierda (igual que el registro de emitidos). */
export function normalizeSerial(hex: string): string {
  return hex.toLowerCase().replace(/^0+(?=.)/, '');
}

interface ParsedRequest {
  certIds: { node: Asn1; hashAlg: string; issuerNameHash: Buffer; issuerKeyHash: Buffer; serial: string }[];
  nonce?: Asn1;
}

function parseRequest(request: Buffer): ParsedRequest {
  const tbs = kids(kids(parse(request))[0]);
  let i = 0;
  while (tbs[i] && tbs[i].tagClass === asn1.Class.CONTEXT_SPECIFIC && (tbs[i].type === 0 || tbs[i].type === 1)) i++; // version, requestorName
  const list = kids(tbs[i]);
  if (!list.length) throw new Error('Petición OCSP sin certificados');
  const certIds = list.map((req) => {
    const node = kids(req)[0];
    const [alg, nameHash, keyHash, serial] = kids(node);
    return {
      node,
      hashAlg: asn1.derToOid(kids(alg)[0].value as string),
      issuerNameHash: Buffer.from(nameHash.value as string, 'binary'),
      issuerKeyHash: Buffer.from(keyHash.value as string, 'binary'),
      serial: normalizeSerial(Buffer.from(serial.value as string, 'binary').toString('hex')),
    };
  });
  const extsNode = tbs.slice(i + 1).find((n) => n.tagClass === asn1.Class.CONTEXT_SPECIFIC && n.type === 2);
  const nonce = extsNode ? kids(kids(extsNode)[0]).find((ext) => asn1.derToOid(kids(ext)[0].value as string) === OID.nonce) : undefined;
  return { certIds, nonce };
}

/** issuerNameHash e issuerKeyHash de la AC con el algoritmo de la petición. */
function issuerHashes(issuer: X509Certificate, alg: string): { name: Buffer; key: Buffer } {
  const tbs = kids(kids(parse(issuer.raw))[0]);
  const offset = tbs[0].tagClass === asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;
  const subjectDer = der(tbs[offset + 4]);
  const keyBits = tlvContent(der(kids(tbs[offset + 5])[1])).subarray(1);
  return { name: createHash(alg).update(subjectDer).digest(), key: createHash(alg).update(keyBits).digest() };
}

/**
 * Arma el OCSPResponse firmado para una petición DER. `keys` son las AC emisoras que atiende este servicio: firma la
 * que emitió el primer certificado pedido (si ninguna, la primera, y todo sale «desconocido»). `lookup` recibe la serie
 * normalizada y dice su estado. Nunca lanza: una petición ilegible da `malformedRequest`.
 */
export async function buildOcspResponse(
  request: Buffer,
  keys: OcspResponderKey[],
  lookup: (serial: string) => Promise<CertStatusRecord>,
  now: Date = new Date(),
): Promise<Buffer> {
  let parsed: ParsedRequest;
  try {
    parsed = parseRequest(request);
  } catch {
    return ocspErrorResponse(OCSP_STATUS.malformedRequest);
  }
  if (!keys.length) return ocspErrorResponse(OCSP_STATUS.unauthorized);
  const cas = keys.map((k) => ({ key: k, cert: new X509Certificate(k.issuerCertPem) }));
  const first = parsed.certIds[0];
  const matches = (cert: X509Certificate, id: ParsedRequest['certIds'][number]) => {
    const alg = HASH_BY_OID[id.hashAlg];
    if (!alg) return false;
    const h = issuerHashes(cert, alg);
    return h.name.equals(id.issuerNameHash) && h.key.equals(id.issuerKeyHash);
  };
  const chosen = cas.find((c) => matches(c.cert, first)) ?? cas[0];
  const key = chosen.key;
  const issuer = chosen.cert;
  const thisUpdate = new Date(Math.floor(now.getTime() / 1000) * 1000);
  const nextUpdate = new Date(thisUpdate.getTime() + OCSP_VALIDITY_MS);

  const singles: Asn1[] = [];
  for (const id of parsed.certIds) {
    // Una serie de otra AC (o con un hash que no soportamos) no es de la AC que firma: «desconocido».
    const ours = matches(issuer, id);
    const rec: CertStatusRecord = ours ? await lookup(id.serial) : { status: 'unknown' };
    const status =
      rec.status === 'good'
        ? asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, false, '')
        : rec.status === 'revoked'
          ? ctx(1, [
              gtime(rec.revokedAt),
              ...(rec.reason != null
                ? [ctx(0, [asn1.create(asn1.Class.UNIVERSAL, asn1.Type.ENUMERATED, false, String.fromCharCode(rec.reason))])]
                : []),
            ])
          : asn1.create(asn1.Class.CONTEXT_SPECIFIC, 2, false, '');
    singles.push(seq([id.node, status, gtime(thisUpdate), ctx(0, [gtime(nextUpdate)])]));
  }

  const keyHash = issuerHashes(issuer, 'sha1').key;
  const tbs = seq([
    ctx(2, [octets(keyHash)]), // responderID byKey
    gtime(thisUpdate),
    seq(singles),
    ...(parsed.nonce ? [ctx(1, [seq([parsed.nonce])])] : []),
  ]);
  const signature = cryptoSign('sha256', der(tbs), createPrivateKey(key.issuerKeyPem));
  const basic = seq([
    tbs,
    seq([oid(OID.sha256WithRsa), asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, '')]),
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.BITSTRING, false, `\u0000${signature.toString('binary')}`),
  ]);
  return der(
    seq([
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.ENUMERATED, false, String.fromCharCode(0)),
      ctx(0, [seq([oid(OID.basicResponse), octets(der(basic))])]),
    ]),
  );
}
