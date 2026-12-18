import { X509Certificate, createHash, randomBytes, verify as cryptoVerify } from 'node:crypto';
import forge from 'node-forge';

/**
 * Evidencia de revocación al momento de firmar (RFC 6960). Se consulta el OCSP que publica el propio certificado
 * (extensión AIA) y se guarda la respuesta firmada COMPLETA: cualquiera puede volver a comprobarla después sin
 * depender de que el servicio siga en línea. Si el certificado no publica OCSP, se dice así; nada se supone.
 */
export type RevocationStatus = 'good' | 'revoked' | 'unknown';

export interface RevocationEvidence {
  method: 'OCSP';
  url: string;
  status: RevocationStatus;
  producedAt: string;
  thisUpdate: string;
  nextUpdate?: string;
  revokedAt?: string;
  /** Quién firmó la respuesta (CN y O) y su número de serie. */
  responder: string;
  responderSerial?: string;
  /** La firma de la respuesta verificó contra el responder, y el responder está autorizado por la AC del certificado. */
  signatureVerified: boolean;
  /** Serie del certificado consultado (hex, minúsculas). */
  certificateSerial: string;
  /** OCSPResponse DER en base64, tal como llegó. */
  response: string;
  sha256: string;
}

export interface RevocationUnavailable {
  method: 'NONE';
  reason: string;
  certificateSerial?: string;
}

export type RevocationResult = RevocationEvidence | RevocationUnavailable;

const OID = {
  sha1: '1.3.14.3.2.26',
  basicResponse: '1.3.6.1.5.5.7.48.1.1',
  nonce: '1.3.6.1.5.5.7.48.1.2',
  ocspSigning: '1.3.6.1.5.5.7.3.9',
};

const SIG_ALGS: Record<string, { hash: string }> = {
  '1.2.840.113549.1.1.5': { hash: 'sha1' },
  '1.2.840.113549.1.1.11': { hash: 'sha256' },
  '1.2.840.113549.1.1.12': { hash: 'sha384' },
  '1.2.840.113549.1.1.13': { hash: 'sha512' },
  '1.2.840.10045.4.3.2': { hash: 'sha256' },
  '1.2.840.10045.4.3.3': { hash: 'sha384' },
  '1.2.840.10045.4.3.4': { hash: 'sha512' },
};

const { asn1 } = forge;
type Asn1 = forge.asn1.Asn1;

const der = (node: Asn1): Buffer => Buffer.from(asn1.toDer(node).getBytes(), 'binary');
const parse = (bytes: Buffer): Asn1 => asn1.fromDer(forge.util.createBuffer(bytes.toString('binary')));
const kids = (node: Asn1): Asn1[] => node.value as Asn1[];
const sha1 = (b: Buffer) => createHash('sha1').update(b).digest();

/** «CN=Foo\nO=Bar» → «Foo · Bar». */
function readable(dn: string): string {
  const pick = (k: string) => dn.split('\n').map((l) => l.trim()).find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1);
  const parts = [pick('CN'), pick('O')].filter((v, i, all): v is string => !!v && all.indexOf(v) === i);
  return parts.length ? parts.join(' · ') : dn.replace(/\n/g, ', ');
}

function generalizedTime(node: Asn1 | undefined): string | undefined {
  if (!node) return undefined;
  const s = node.value as string;
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`).toISOString() : undefined;
}

/** URLs de la extensión AIA (`OCSP - URI:` y `CA Issuers - URI:`). */
export function authorityInfoAccess(cert: X509Certificate): { ocsp: string[]; caIssuers: string[] } {
  const out = { ocsp: [] as string[], caIssuers: [] as string[] };
  for (const line of (cert.infoAccess ?? '').split('\n')) {
    const m = line.match(/^(OCSP|CA Issuers) - URI:(\S+)/);
    if (m) (m[1] === 'OCSP' ? out.ocsp : out.caIssuers).push(m[2]);
  }
  return out;
}

/** Contenido de un TLV DER (sin etiqueta ni longitud). */
function tlvContent(tlv: Buffer): Buffer {
  const len = tlv[1];
  const header = len < 0x80 ? 2 : 2 + (len & 0x7f);
  return tlv.subarray(header);
}

/** tbsCertificate → { serial INTEGER, subject Name, spki BIT STRING value }. */
function certParts(cert: X509Certificate): { serial: Asn1; subjectDer: Buffer; publicKeyBits: Buffer } {
  const tbs = kids(kids(parse(cert.raw))[0]);
  const offset = tbs[0].tagClass === asn1.Class.CONTEXT_SPECIFIC ? 1 : 0; // version [0] EXPLICIT, opcional
  const spki = kids(tbs[offset + 5]);
  // forge puede decodificar el contenido del BIT STRING como ASN.1: se toma su DER y se quita la cabecera TLV y el
  // byte de bits sin usar.
  const bits = tlvContent(der(spki[1])).subarray(1);
  return { serial: tbs[offset], subjectDer: der(tbs[offset + 4]), publicKeyBits: bits };
}

function certId(leaf: X509Certificate, issuer: X509Certificate): Asn1 {
  const i = certParts(issuer);
  const l = certParts(leaf);
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(OID.sha1).getBytes()),
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, ''),
    ]),
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, sha1(i.subjectDer).toString('binary')),
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, sha1(i.publicKeyBits).toString('binary')),
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, l.serial.value as string),
  ]);
}

/** OCSPRequest con un solo CertID (SHA-1, lo que aceptan todos los responders) y nonce. */
export function buildOcspRequest(leaf: X509Certificate, issuer: X509Certificate): { der: Buffer; nonce: Buffer } {
  const nonce = randomBytes(16);
  const nonceExt = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(OID.nonce).getBytes()),
    asn1.create(
      asn1.Class.UNIVERSAL,
      asn1.Type.OCTETSTRING,
      false,
      asn1.toDer(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, nonce.toString('binary'))).getBytes(),
    ),
  ]);
  const tbs = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [certId(leaf, issuer)]),
    ]),
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 2, true, [asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [nonceExt])]),
  ]);
  return { der: der(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [tbs])), nonce };
}

export interface ParsedOcspResponse {
  status: RevocationStatus;
  producedAt: string;
  thisUpdate: string;
  nextUpdate?: string;
  revokedAt?: string;
  serialHex: string;
  responder?: X509Certificate;
  signatureVerified: boolean;
}

/**
 * Lee un OCSPResponse y verifica su firma. El responder vale si es la AC emisora o un certificado que ella emitió con
 * `id-kp-OCSPSigning` (RFC 6960 §4.2.2.2). Lanza si la respuesta no es `successful` o no trae la serie pedida.
 */
export function parseOcspResponse(response: Buffer, leaf: X509Certificate, issuer: X509Certificate): ParsedOcspResponse {
  const root = kids(parse(response));
  const status = (root[0].value as string).charCodeAt(0);
  if (status !== 0) throw new Error(`El servicio OCSP respondió con estado ${status} (no exitoso)`);
  const bytes = kids(kids(root[1])[0]);
  if (asn1.derToOid(bytes[0].value as string) !== OID.basicResponse) throw new Error('Respuesta OCSP de tipo desconocido');
  const basic = kids(parse(Buffer.from(bytes[1].value as string, 'binary')));
  const tbsNode = basic[0];
  const tbs = kids(tbsNode);
  let i = 0;
  if (tbs[i].tagClass === asn1.Class.CONTEXT_SPECIFIC && tbs[i].type === 0) i++; // version
  i++; // responderID
  const producedAt = generalizedTime(tbs[i++])!;
  const responses = kids(tbs[i]);

  const wantSerial = (certParts(leaf).serial.value as string);
  const single = responses.map(kids).find((r) => (kids(r[0])[3].value as string) === wantSerial);
  if (!single) throw new Error('La respuesta OCSP no trae el certificado consultado');
  const statusNode = single[1];
  const certStatus: RevocationStatus = statusNode.type === 0 ? 'good' : statusNode.type === 1 ? 'revoked' : 'unknown';
  const revokedAt = certStatus === 'revoked' ? generalizedTime(kids(statusNode)[0]) : undefined;
  const thisUpdate = generalizedTime(single[2])!;
  const nextNode = single.slice(3).find((n) => n.tagClass === asn1.Class.CONTEXT_SPECIFIC && n.type === 0);
  const nextUpdate = nextNode ? generalizedTime(kids(nextNode)[0]) : undefined;

  // Firma: sobre el DER de tbsResponseData.
  const sigAlg = asn1.derToOid(kids(basic[1])[0].value as string);
  const signature = tlvContent(der(basic[2])).subarray(1);
  const certsNode = basic[3] && basic[3].tagClass === asn1.Class.CONTEXT_SPECIFIC ? kids(kids(basic[3])[0]) : [];
  const embedded = certsNode.map((c) => new X509Certificate(der(c)));
  const candidates = [...embedded, issuer];
  let responder: X509Certificate | undefined;
  let signatureVerified = false;
  const alg = SIG_ALGS[sigAlg];
  for (const cand of candidates) {
    if (!alg) break;
    let ok = false;
    try {
      ok = cryptoVerify(alg.hash, der(tbsNode), cand.publicKey, signature);
    } catch {
      ok = false;
    }
    if (!ok) continue;
    const authorized =
      cand.fingerprint256 === issuer.fingerprint256 ||
      (cand.checkIssued(issuer) && cand.verify(issuer.publicKey) && (cand.keyUsage ?? []).includes(OID.ocspSigning));
    responder = cand;
    signatureVerified = authorized;
    if (authorized) break;
  }

  return {
    status: certStatus,
    producedAt,
    thisUpdate,
    nextUpdate,
    revokedAt,
    serialHex: Buffer.from(wantSerial, 'binary').toString('hex'),
    responder,
    signatureVerified,
  };
}

async function fetchIssuer(url: string): Promise<X509Certificate | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return new X509Certificate(Buffer.from(await res.arrayBuffer()));
  } catch {
    return null;
  }
}

/**
 * Consulta el OCSP del certificado del firmante y devuelve la evidencia. `chainPem` son los certificados que ya se
 * tienen (la AC emisora suele venir ahí); si no está, se baja de la URL `CA Issuers` del propio certificado.
 * Nunca lanza: un fallo de red o una respuesta inválida se devuelve como `NONE` con el motivo.
 */
export async function checkRevocation(leafPem: string, chainPem: string[] = []): Promise<RevocationResult> {
  let leaf: X509Certificate;
  try {
    leaf = new X509Certificate(leafPem);
  } catch {
    return { method: 'NONE', reason: 'Certificado ilegible' };
  }
  const serial = leaf.serialNumber.toLowerCase();
  const aia = authorityInfoAccess(leaf);
  if (!aia.ocsp.length) {
    return { method: 'NONE', reason: 'El certificado no publica servicio OCSP (sin extensión AIA)', certificateSerial: serial };
  }
  let issuer: X509Certificate | null = null;
  for (const pem of chainPem) {
    try {
      const c = new X509Certificate(pem);
      if (leaf.checkIssued(c) && leaf.verify(c.publicKey)) issuer = c;
    } catch {
      // siguiente
    }
  }
  for (const url of aia.caIssuers) {
    if (issuer) break;
    const c = await fetchIssuer(url);
    if (c && leaf.checkIssued(c) && leaf.verify(c.publicKey)) issuer = c;
  }
  if (!issuer) return { method: 'NONE', reason: 'No se encontró el certificado de la AC emisora para consultar OCSP', certificateSerial: serial };

  const url = aia.ocsp[0];
  try {
    const req = buildOcspRequest(leaf, issuer);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/ocsp-request', accept: 'application/ocsp-response' },
      body: new Uint8Array(req.der),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { method: 'NONE', reason: `El servicio OCSP respondió HTTP ${res.status}`, certificateSerial: serial };
    const body = Buffer.from(await res.arrayBuffer());
    const parsed = parseOcspResponse(body, leaf, issuer);
    return {
      method: 'OCSP',
      url,
      status: parsed.status,
      producedAt: parsed.producedAt,
      thisUpdate: parsed.thisUpdate,
      ...(parsed.nextUpdate ? { nextUpdate: parsed.nextUpdate } : {}),
      ...(parsed.revokedAt ? { revokedAt: parsed.revokedAt } : {}),
      responder: parsed.responder ? readable(parsed.responder.subject) : 'desconocido',
      ...(parsed.responder ? { responderSerial: parsed.responder.serialNumber.toLowerCase() } : {}),
      signatureVerified: parsed.signatureVerified,
      certificateSerial: serial,
      response: body.toString('base64'),
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  } catch (error) {
    return { method: 'NONE', reason: `Consulta OCSP fallida: ${(error as Error).message}`, certificateSerial: serial };
  }
}
