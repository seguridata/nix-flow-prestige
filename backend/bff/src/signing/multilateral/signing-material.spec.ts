import { createVerify, generateKeyPairSync, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FIXTURE_PASSWORD as PASSWORD, makePemFixture as makeFixture } from './pem.fixture';
import { assertRsaKey, parseSigningMaterial } from './signing-material';

const good = makeFixture();

describe('parseSigningMaterial', () => {
  it('acepta certificado y llave PEM sin cifrar', () => {
    const m = parseSigningMaterial({ certificatePem: good.certificatePem, privateKeyPem: good.privateKeyPem });
    expect(m.serialNumber.toLowerCase()).toBe('01a2b3c4d5');
    expect(m.subject).toContain('Firmante de Prueba');
    expect(m.certificateDer.length).toBeGreaterThan(100);
  });

  it('acepta una llave cifrada con la contraseña correcta', () => {
    const m = parseSigningMaterial({
      certificatePem: good.certificatePem,
      privateKeyPem: good.encryptedKeyPem,
      password: PASSWORD,
    });
    expect(m.issuer).toContain('Firmante de Prueba');
  });

  it('rechaza una contraseña incorrecta con INVALID_SIGNING_MATERIAL', () => {
    expect(() =>
      parseSigningMaterial({ certificatePem: good.certificatePem, privateKeyPem: good.encryptedKeyPem, password: 'otra' }),
    ).toThrowError(expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }));
  });

  it('rechaza una llave que no corresponde al certificado', () => {
    const other = makeFixture();
    expect(() =>
      parseSigningMaterial({ certificatePem: good.certificatePem, privateKeyPem: other.privateKeyPem }),
    ).toThrowError(expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }));
  });

  it('rechaza un certificado vencido', () => {
    const expired = makeFixture({
      notBefore: new Date(Date.now() - 400 * 86_400_000),
      notAfter: new Date(Date.now() - 86_400_000),
    });
    expect(() =>
      parseSigningMaterial({ certificatePem: expired.certificatePem, privateKeyPem: expired.privateKeyPem }),
    ).toThrowError(expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }));
  });

  it('rechaza un certificado aún no vigente', () => {
    const future = makeFixture({
      notBefore: new Date(Date.now() + 86_400_000),
      notAfter: new Date(Date.now() + 400 * 86_400_000),
    });
    expect(() =>
      parseSigningMaterial({ certificatePem: future.certificatePem, privateKeyPem: future.privateKeyPem }),
    ).toThrowError(expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }));
  });

  it('rechaza un certificado en DER (sin cabecera PEM)', () => {
    const der = new X509Certificate(good.certificatePem).raw.toString('latin1');
    expect(() => parseSigningMaterial({ certificatePem: der, privateKeyPem: good.privateKeyPem })).toThrowError(
      expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }),
    );
  });

  it('usa el primer certificado de un PEM con varios', () => {
    const second = makeFixture({ cn: 'Otro Certificado' });
    const m = parseSigningMaterial({
      certificatePem: good.certificatePem + second.certificatePem,
      privateKeyPem: good.privateKeyPem,
    });
    expect(m.subject).toContain('Firmante de Prueba');
  });

  it('signSha256 produce una firma RSA-SHA256 verificable con el certificado', () => {
    const m = parseSigningMaterial({ certificatePem: good.certificatePem, privateKeyPem: good.privateKeyPem });
    const data = Buffer.from('datos a firmar');
    const signature = m.signSha256(data);
    const ok = createVerify('sha256').update(data).verify(new X509Certificate(good.certificatePem).publicKey, signature);
    expect(ok).toBe(true);
  });

  it('el mensaje de error nunca contiene la contraseña ni el cuerpo de la llave', () => {
    const body = good.encryptedKeyPem.split('\n').slice(1, 3).join('');
    let caught: unknown;
    try {
      parseSigningMaterial({ certificatePem: good.certificatePem, privateKeyPem: good.encryptedKeyPem, password: 'mala-clave' });
    } catch (e) {
      caught = e;
    }
    const text = JSON.stringify(caught) + String((caught as Error).message);
    expect(text).not.toContain('mala-clave');
    expect(text).not.toContain(body);
    expect(text).not.toContain(PASSWORD);
  });

  it('rechaza material que excede los topes de tamaño', () => {
    expect(() =>
      parseSigningMaterial({ certificatePem: good.certificatePem + 'A'.repeat(20_000), privateKeyPem: good.privateKeyPem }),
    ).toThrowError(expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }));
    expect(() =>
      parseSigningMaterial({
        certificatePem: good.certificatePem,
        privateKeyPem: good.encryptedKeyPem,
        password: 'x'.repeat(257),
      }),
    ).toThrowError(expect.objectContaining({ response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }));
  });
});

describe('assertRsaKey', () => {
  it('acepta una llave RSA', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() => assertRsaKey(privateKey)).not.toThrow();
  });

  it('rechaza una llave EC con INVALID_SIGNING_MATERIAL antes de llamar al servicio', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    expect(() => assertRsaKey(privateKey)).toThrowError(
      expect.objectContaining({ status: 400, response: expect.objectContaining({ error: 'INVALID_SIGNING_MATERIAL' }) }),
    );
  });

  it('rechaza una llave RSA-PSS, que no es RSA PKCS#1 v1.5', () => {
    const { privateKey } = generateKeyPairSync('rsa-pss', { modulusLength: 2048 });
    expect(() => assertRsaKey(privateKey)).toThrowError(expect.objectContaining({ status: 400 }));
  });
});
