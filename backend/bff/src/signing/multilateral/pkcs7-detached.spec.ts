import { X509Certificate, createVerify } from 'node:crypto';
import forge from 'node-forge';
import { describe, expect, it } from 'vitest';
import { buildDetachedPkcs7 } from './pkcs7-detached';
import { makePemFixture } from './pem.fixture';
import { parseSigningMaterial } from './signing-material';

const fixture = makePemFixture();
const material = parseSigningMaterial({ certificatePem: fixture.certificatePem, privateKeyPem: fixture.privateKeyPem });
const HASH = Buffer.from('ab'.repeat(32), 'hex');
const AT = new Date('2026-10-27T12:00:00Z');

const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';

const asn1 = forge.asn1;
const oidOf = (node: forge.asn1.Asn1) => asn1.derToOid(node.value as string);

/** Navega ContentInfo → [0] EXPLICIT → SignedData y devuelve sus partes. */
function parts(der: Buffer) {
  const contentInfo = asn1.fromDer(forge.util.createBuffer(der.toString('binary')));
  const signedData = (contentInfo.value as forge.asn1.Asn1[])[1]!.value![0] as forge.asn1.Asn1;
  const fields = signedData.value as forge.asn1.Asn1[];
  const signerInfo = (fields[fields.length - 1]!.value as forge.asn1.Asn1[])[0]!;
  const siFields = signerInfo.value as forge.asn1.Asn1[];
  return { contentInfo, signedData, fields, signerInfo, siFields };
}

describe('buildDetachedPkcs7', () => {
  it('es un ContentInfo de tipo signedData', () => {
    const { contentInfo } = parts(buildDetachedPkcs7(material, HASH, AT));
    expect(oidOf((contentInfo.value as forge.asn1.Asn1[])[0]!)).toBe(OID_SIGNED_DATA);
  });

  it('el messageDigest del resultado es exactamente el hash dado', () => {
    const { siFields } = parts(buildDetachedPkcs7(material, HASH, AT));
    const attrs = siFields[3]!.value as forge.asn1.Asn1[];
    const digestAttr = attrs.find((a) => oidOf((a.value as forge.asn1.Asn1[])[0]!) === OID_MESSAGE_DIGEST)!;
    const octets = ((digestAttr.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!.value as string;
    expect(Buffer.from(octets, 'binary').equals(HASH)).toBe(true);
  });

  it('la firma verifica contra el certificado sobre el DER de los atributos firmados', () => {
    const { siFields } = parts(buildDetachedPkcs7(material, HASH, AT));
    const attrs = siFields[3]!;
    const asSet = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, attrs.value as forge.asn1.Asn1[]);
    const signedBytes = Buffer.from(asn1.toDer(asSet).getBytes(), 'binary');
    const signature = Buffer.from(siFields[5]!.value as string, 'binary');
    const ok = createVerify('sha256')
      .update(signedBytes)
      .verify(new X509Certificate(fixture.certificatePem).publicKey, signature);
    expect(ok).toBe(true);
  });

  it('incluye el certificado del firmante y su emisor y serial', () => {
    const { fields, siFields } = parts(buildDetachedPkcs7(material, HASH, AT));
    const certs = fields.find((f) => f.tagClass === asn1.Class.CONTEXT_SPECIFIC && f.type === 0)!;
    const embedded = Buffer.from(asn1.toDer((certs.value as forge.asn1.Asn1[])[0]!).getBytes(), 'binary');
    expect(embedded.equals(material.certificateDer)).toBe(true);
    const issuerAndSerial = siFields[1]!.value as forge.asn1.Asn1[];
    const serial = Buffer.from(issuerAndSerial[1]!.value as string, 'binary').toString('hex');
    expect(serial.replace(/^0+/, '')).toBe(material.serialNumber.toLowerCase().replace(/^0+/, ''));
  });

  it('es determinista para el mismo hash y la misma hora', () => {
    expect(buildDetachedPkcs7(material, HASH, AT).equals(buildDetachedPkcs7(material, HASH, AT))).toBe(true);
  });

  it('un hash que no mide 32 bytes lanza error', () => {
    expect(() => buildDetachedPkcs7(material, Buffer.alloc(20), AT)).toThrow();
  });
});
