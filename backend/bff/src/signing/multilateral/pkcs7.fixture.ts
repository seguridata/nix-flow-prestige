import { createPrivateKey, sign } from 'node:crypto';
import forge from 'node-forge';
import { X509Certificate } from 'node:crypto';

/** Solo para pruebas: arma el PKCS#7 desprendido que arma el navegador, con una llave que el test posee. */

const { asn1 } = forge;
const { Class, Type } = asn1;

const OID = {
  signedData: '1.2.840.113549.1.7.2',
  data: '1.2.840.113549.1.7.1',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  sha256: '2.16.840.1.101.3.4.2.1',
  rsa: '1.2.840.113549.1.1.1',
};

type Node = forge.asn1.Asn1;
const oid = (v: string): Node => asn1.create(Class.UNIVERSAL, Type.OID, false, asn1.oidToDer(v).getBytes());
const seq = (c: Node[]): Node => asn1.create(Class.UNIVERSAL, Type.SEQUENCE, true, c);
const set = (c: Node[]): Node => asn1.create(Class.UNIVERSAL, Type.SET, true, c);
const nul = (): Node => asn1.create(Class.UNIVERSAL, Type.NULL, false, '');
const int = (n: number): Node => asn1.create(Class.UNIVERSAL, Type.INTEGER, false, asn1.integerToDer(n).getBytes());
const octets = (b: string): Node => asn1.create(Class.UNIVERSAL, Type.OCTETSTRING, false, b);
const tagged = (tag: number, c: Node[]): Node => asn1.create(Class.CONTEXT_SPECIFIC, tag, true, c);
const attribute = (t: string, v: Node): Node => seq([oid(t), set([v])]);
const der = (n: Node): string => asn1.toDer(n).getBytes();
const algorithm = (id: string): Node => seq([oid(id), nul()]);

export interface BuildOptions {
  certificatePem: string;
  /** Llave con la que se firma; por defecto la del certificado (para firmar «con otra llave», pasar otra). */
  privateKeyPem: string;
  hash: Buffer;
  at?: Date;
  /** Certificado a incrustar en `certificates`; por defecto el propio. `null` = no incrustar. */
  embed?: Buffer | null;
  /** Variantes malformadas (bien firmadas) para probar el verificador. */
  eContent?: Buffer;
  contentTypeOid?: string;
  /** Agrega un segundo valor al atributo messageDigest. */
  duplicateDigestValue?: boolean;
  /** Codifica el messageDigest como BIT STRING en vez de OCTET STRING. */
  digestAsBitString?: boolean;
}

export function buildClientPkcs7(opts: BuildOptions): Buffer {
  const certDer = new X509Certificate(opts.certificatePem).raw;
  const digestValue = opts.digestAsBitString
    ? asn1.create(Class.UNIVERSAL, Type.BITSTRING, false, String.fromCharCode(0) + opts.hash.toString('binary'))
    : octets(opts.hash.toString('binary'));
  const digestAttr = opts.duplicateDigestValue
    ? seq([oid(OID.messageDigest), set([digestValue, octets(opts.hash.toString('binary'))])])
    : attribute(OID.messageDigest, digestValue);
  const attrs = [
    attribute(OID.contentType, oid(opts.contentTypeOid ?? OID.data)),
    attribute(OID.signingTime, asn1.create(Class.UNIVERSAL, Type.UTCTIME, false, asn1.dateToUtcTime(opts.at ?? new Date()))),
    digestAttr,
  ].sort((a, b) => Buffer.compare(Buffer.from(der(a), 'binary'), Buffer.from(der(b), 'binary')));

  const key = createPrivateKey(opts.privateKeyPem);
  const signature = sign('sha256', Buffer.from(der(set(attrs)), 'binary'), key);

  const cert = asn1.fromDer(forge.util.createBuffer(certDer.toString('binary')));
  const tbs = (cert.value as Node[])[0]!.value as Node[];
  const offset = tbs[0]!.tagClass === Class.CONTEXT_SPECIFIC && tbs[0]!.type === 0 ? 1 : 0;

  const embedded = opts.embed === null ? [] : [asn1.fromDer(forge.util.createBuffer((opts.embed ?? certDer).toString('binary')))];
  const signerInfo = seq([
    int(1),
    seq([tbs[offset + 2]!, tbs[offset]!]),
    algorithm(OID.sha256),
    tagged(0, attrs),
    algorithm(OID.rsa),
    octets(signature.toString('binary')),
  ]);
  const signedData = seq([
    int(1),
    set([algorithm(OID.sha256)]),
    seq([oid(OID.data), ...(opts.eContent ? [tagged(0, [octets(opts.eContent.toString('binary'))])] : [])]),
    ...(embedded.length ? [tagged(0, embedded)] : []),
    set([signerInfo]),
  ]);
  return Buffer.from(der(seq([oid(OID.signedData), tagged(0, [signedData])])), 'binary');
}
