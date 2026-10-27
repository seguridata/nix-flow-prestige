import forge from 'node-forge';
import type { SigningMaterial } from './signing-material';

const { asn1 } = forge;
const { Class, Type } = asn1;

const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_DATA = '1.2.840.113549.1.7.1';
const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
const OID_RSA = '1.2.840.113549.1.1.1';

type Node = forge.asn1.Asn1;

const oid = (value: string): Node => asn1.create(Class.UNIVERSAL, Type.OID, false, asn1.oidToDer(value).getBytes());
const seq = (children: Node[]): Node => asn1.create(Class.UNIVERSAL, Type.SEQUENCE, true, children);
const set = (children: Node[]): Node => asn1.create(Class.UNIVERSAL, Type.SET, true, children);
const nul = (): Node => asn1.create(Class.UNIVERSAL, Type.NULL, false, '');
const int = (n: number): Node => asn1.create(Class.UNIVERSAL, Type.INTEGER, false, asn1.integerToDer(n).getBytes());
const octets = (bytes: string): Node => asn1.create(Class.UNIVERSAL, Type.OCTETSTRING, false, bytes);
const tagged = (tag: number, children: Node[]): Node => asn1.create(Class.CONTEXT_SPECIFIC, tag, true, children);
const attribute = (type: string, value: Node): Node => seq([oid(type), set([value])]);
const der = (node: Node): string => asn1.toDer(node).getBytes();
const algorithm = (id: string): Node => seq([oid(id), nul()]);

/**
 * PKCS#7 `SignedData` desprendido (RFC 5652) cuyo atributo `messageDigest` es el
 * `hash` recibido tal cual. `forge.pkcs7` recalcula ese atributo a partir del
 * contenido y descartaría el hash que dicta el servicio, por eso se arma a mano.
 * Se firma el DER de los atributos firmados (como `SET`) con la llave del material.
 */
export function buildDetachedPkcs7(material: SigningMaterial, hash: Buffer, signingTime: Date): Buffer {
  if (hash.length !== 32) throw new Error('El hash a firmar debe medir 32 bytes (SHA-256)');

  const attrs = [
    attribute(OID_CONTENT_TYPE, oid(OID_DATA)),
    attribute(OID_SIGNING_TIME, asn1.create(Class.UNIVERSAL, Type.UTCTIME, false, asn1.dateToUtcTime(signingTime))),
    attribute(OID_MESSAGE_DIGEST, octets(hash.toString('binary'))),
  ].sort((a, b) => Buffer.compare(Buffer.from(der(a), 'binary'), Buffer.from(der(b), 'binary'))); // orden DER de un SET OF

  const signature = material.signSha256(Buffer.from(der(set(attrs)), 'binary'));

  // Emisor y serial tal como están codificados en el certificado.
  const cert = asn1.fromDer(forge.util.createBuffer(material.certificateDer.toString('binary')));
  const tbs = (cert.value as Node[])[0]!;
  const tbsFields = tbs.value as Node[];
  const offset = tbsFields[0]!.tagClass === Class.CONTEXT_SPECIFIC && tbsFields[0]!.type === 0 ? 1 : 0;
  const serial = tbsFields[offset]!;
  const issuer = tbsFields[offset + 2]!;

  const signerInfo = seq([
    int(1),
    seq([issuer, serial]),
    algorithm(OID_SHA256),
    tagged(0, attrs),
    algorithm(OID_RSA),
    octets(signature.toString('binary')),
  ]);

  const signedData = seq([
    int(1),
    set([algorithm(OID_SHA256)]),
    seq([oid(OID_DATA)]),
    tagged(0, [cert]),
    set([signerInfo]),
  ]);

  return Buffer.from(der(seq([oid(OID_SIGNED_DATA), tagged(0, [signedData])])), 'binary');
}
