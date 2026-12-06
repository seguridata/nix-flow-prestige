import { X509Certificate, createVerify, timingSafeEqual } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import forge from 'node-forge';

const { asn1 } = forge;
const { Class, Type } = asn1;
type Node = forge.asn1.Asn1;

const OID_DATA = '1.2.840.113549.1.7.1';
const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
const SIGNATURE_ALGORITHMS = ['1.2.840.113549.1.1.1', '1.2.840.113549.1.1.11']; // rsaEncryption, sha256WithRSAEncryption

/** Mensaje fijo: nunca incluye el PKCS#7 ni el hash. */
const invalid = () =>
  new BadRequestException({ error: 'INVALID_SIGNATURE', message: 'La firma no corresponde al hash ni al certificado' });

const der = (node: Node): Buffer => Buffer.from(asn1.toDer(node).getBytes(), 'binary');
const oidOf = (node: Node | undefined): string => asn1.derToOid((node?.value as string) ?? '');
const children = (node: Node | undefined): Node[] => (Array.isArray(node?.value) ? (node!.value as Node[]) : []);

/**
 * Verifica un PKCS#7 desprendido (RFC 5652) armado en el navegador: el `messageDigest` es EXACTAMENTE el hash que el
 * BFF pidió al servicio, el firmante es el del certificado esperado y la firma RSA-SHA256 sobre el DER de los
 * atributos firmados verifica con la llave pública del certificado. Lanza 400 `INVALID_SIGNATURE` en cualquier otro caso.
 */
export function verifyDetachedPkcs7(pkcs7: Buffer, expectedHash: Buffer, certificateDer: Buffer): void {
  try {
    check(pkcs7, expectedHash, certificateDer);
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw invalid();
  }
}

function check(pkcs7: Buffer, expectedHash: Buffer, certificateDer: Buffer): void {
  if (expectedHash.length !== 32) throw invalid();

  const contentInfo = asn1.fromDer(forge.util.createBuffer(pkcs7.toString('binary')));
  const [contentType, explicit] = children(contentInfo);
  if (oidOf(contentType) !== OID_SIGNED_DATA) throw invalid();
  const fields = children(children(explicit)[0]); // SignedData
  const signerInfos = fields[fields.length - 1];
  if (!signerInfos || signerInfos.type !== Type.SET || children(signerInfos).length !== 1) throw invalid();

  // Desprendido: encapContentInfo es solo `id-data`, sin eContent (el contenido es el hash que dictó el servicio).
  const encap = children(fields[2]);
  if (fields[2]?.type !== Type.SEQUENCE || encap.length !== 1 || oidOf(encap[0]) !== OID_DATA) throw invalid();

  // Si el PKCS#7 incrusta certificados, el primero debe ser el esperado. Ambos lados se comparan re-codificados en
  // DER: un certificado en BER no mínimo no debe colarse ni rechazarse por la forma de codificarlo.
  const embedded = fields.find((f) => f.tagClass === Class.CONTEXT_SPECIFIC && f.type === 0);
  const expectedCert = der(asn1.fromDer(forge.util.createBuffer(certificateDer.toString('binary'))));
  if (embedded && !der(children(embedded)[0]!).equals(expectedCert)) throw invalid();

  // Emisor y serial del certificado esperado, tal como están codificados en él.
  const tbs = children(children(asn1.fromDer(forge.util.createBuffer(certificateDer.toString('binary'))))[0]);
  const offset = tbs[0]?.tagClass === Class.CONTEXT_SPECIFIC && tbs[0].type === 0 ? 1 : 0;
  const issuer = tbs[offset + 2];
  const serial = tbs[offset];

  const [, sid, digestAlgorithm, signedAttrs, signatureAlgorithm, signature] = children(children(signerInfos)[0]);
  if (!sid || !signedAttrs || !signature) throw invalid();
  const [sidIssuer, sidSerial] = children(sid);
  if (!issuer || !serial || !der(sidIssuer!).equals(der(issuer)) || !der(sidSerial!).equals(der(serial))) throw invalid();
  if (oidOf(children(digestAlgorithm)[0]) !== OID_SHA256) throw invalid();
  if (!SIGNATURE_ALGORITHMS.includes(oidOf(children(signatureAlgorithm)[0]))) throw invalid();
  if (signedAttrs.tagClass !== Class.CONTEXT_SPECIFIC || signedAttrs.type !== 0) throw invalid();

  const attrs = children(signedAttrs);
  const find = (type: string) => attrs.filter((a) => oidOf(children(a)[0]) === type);
  const [digestAttr, ...extraDigests] = find(OID_MESSAGE_DIGEST);
  const [typeAttr, ...extraTypes] = find(OID_CONTENT_TYPE);
  if (!digestAttr || extraDigests.length || !typeAttr || extraTypes.length) throw invalid();
  // Cada atributo lleva exactamente un valor: contentType = id-data y messageDigest un OCTET STRING.
  const typeValues = children(children(typeAttr)[1]);
  if (typeValues.length !== 1 || oidOf(typeValues[0]) !== OID_DATA) throw invalid();
  const digestValues = children(children(digestAttr)[1]);
  const digestNode = digestValues[0];
  if (digestValues.length !== 1 || digestNode?.tagClass !== Class.UNIVERSAL || digestNode.type !== Type.OCTETSTRING || digestNode.constructed) {
    throw invalid();
  }
  const digest = Buffer.from(String(digestNode.value), 'binary');
  if (digest.length !== expectedHash.length || !timingSafeEqual(digest, expectedHash)) throw invalid();

  // La firma cubre el DER de los atributos como SET (RFC 5652 §5.4).
  const signedBytes = der(asn1.create(Class.UNIVERSAL, Type.SET, true, attrs));
  const ok = createVerify('sha256')
    .update(signedBytes)
    .verify(new X509Certificate(certificateDer).publicKey, Buffer.from(String(signature.value), 'binary'));
  if (!ok) throw invalid();
}
