import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makePemFixture } from './pem.fixture';
import { buildClientPkcs7 } from './pkcs7.fixture';
import { verifyDetachedPkcs7 } from './pkcs7-verify';

const owner = makePemFixture({ cn: 'Firmante de Prueba' });
const other = makePemFixture({ cn: 'Otra Persona' });
const certDer = new X509Certificate(owner.certificatePem).raw;
const HASH = Buffer.from('ab'.repeat(32), 'hex');
const AT = new Date('2026-12-01T12:00:00Z');

const build = (over: Partial<Parameters<typeof buildClientPkcs7>[0]> = {}) =>
  buildClientPkcs7({ certificatePem: owner.certificatePem, privateKeyPem: owner.privateKeyPem, hash: HASH, at: AT, ...over });

const rejects = (fn: () => void) =>
  expect(fn).toThrowError(expect.objectContaining({ status: 400, response: expect.objectContaining({ error: 'INVALID_SIGNATURE' }) }));

describe('verifyDetachedPkcs7', () => {
  it('acepta un PKCS#7 firmado con la llave del certificado sobre el hash esperado', () => {
    expect(() => verifyDetachedPkcs7(build(), HASH, certDer)).not.toThrow();
  });

  it('acepta un PKCS#7 sin certificado incrustado', () => {
    expect(() => verifyDetachedPkcs7(build({ embed: null }), HASH, certDer)).not.toThrow();
  });

  it('rechaza un hash distinto al pedido', () => {
    rejects(() => verifyDetachedPkcs7(build(), Buffer.from('cd'.repeat(32), 'hex'), certDer));
  });

  it('rechaza un PKCS#7 firmado con la llave de otra persona', () => {
    rejects(() => verifyDetachedPkcs7(build({ privateKeyPem: other.privateKeyPem }), HASH, certDer));
  });

  it('rechaza un PKCS#7 firmado sobre otro hash aunque el atributo diga el esperado', () => {
    // El atributo se arma con el hash esperado pero la firma se hizo con otros atributos: se simula alterando un byte de la firma.
    const bad = Buffer.from(build());
    bad[bad.length - 5] = bad[bad.length - 5]! ^ 0xff;
    rejects(() => verifyDetachedPkcs7(bad, HASH, certDer));
  });

  it('rechaza si el emisor del PKCS#7 no es el del certificado esperado', () => {
    const otherDer = new X509Certificate(other.certificatePem).raw;
    rejects(() => verifyDetachedPkcs7(build(), HASH, otherDer));
  });

  it('rechaza un certificado incrustado distinto al esperado', () => {
    rejects(() => verifyDetachedPkcs7(build({ embed: new X509Certificate(other.certificatePem).raw }), HASH, certDer));
  });

  it('rechaza un PKCS#7 que no es desprendido (trae eContent)', () => {
    rejects(() => verifyDetachedPkcs7(build({ eContent: Buffer.from('contenido') }), HASH, certDer));
  });

  it('rechaza un atributo contentType distinto de id-data', () => {
    rejects(() => verifyDetachedPkcs7(build({ contentTypeOid: '1.2.840.113549.1.7.2' }), HASH, certDer));
  });

  it('rechaza un messageDigest con dos valores o que no es OCTET STRING', () => {
    rejects(() => verifyDetachedPkcs7(build({ duplicateDigestValue: true }), HASH, certDer));
    rejects(() => verifyDetachedPkcs7(build({ digestAsBitString: true }), HASH, certDer));
  });

  it('rechaza basura y un PKCS#7 truncado', () => {
    rejects(() => verifyDetachedPkcs7(Buffer.from('no es un pkcs7'), HASH, certDer));
    rejects(() => verifyDetachedPkcs7(build().subarray(0, 40), HASH, certDer));
    rejects(() => verifyDetachedPkcs7(Buffer.alloc(0), HASH, certDer));
  });

  it('un hash esperado que no mide 32 bytes se rechaza', () => {
    rejects(() => verifyDetachedPkcs7(build(), Buffer.alloc(20), certDer));
  });

  it('el mensaje de error no incluye el PKCS#7 ni el hash', () => {
    let caught: unknown;
    try {
      verifyDetachedPkcs7(build(), Buffer.from('cd'.repeat(32), 'hex'), certDer);
    } catch (e) {
      caught = e;
    }
    const text = JSON.stringify(caught) + String((caught as Error).message);
    expect(text).not.toContain(build().toString('base64').slice(0, 40));
    expect(text).not.toContain('abababab');
  });
});
