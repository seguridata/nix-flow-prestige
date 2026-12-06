import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseCertificate } from './certificate-info';
import { makePemFixture } from './pem.fixture';

const good = makePemFixture();
const invalid = expect.objectContaining({ status: 400, response: expect.objectContaining({ error: 'INVALID_CERTIFICATE' }) });

describe('parseCertificate', () => {
  it('acepta un certificado PEM vigente y devuelve sus datos públicos', () => {
    const c = parseCertificate(good.certificatePem);
    expect(c.serialNumber.toLowerCase()).toBe('01a2b3c4d5');
    expect(c.subject).toContain('Firmante de Prueba');
    expect(c.certificateDer.equals(new X509Certificate(good.certificatePem).raw)).toBe(true);
    expect(new Date(c.notAfter).getTime()).toBeGreaterThan(Date.now());
  });

  it('rechaza un certificado vencido', () => {
    const expired = makePemFixture({ notBefore: new Date(Date.now() - 400 * 86_400_000), notAfter: new Date(Date.now() - 86_400_000) });
    expect(() => parseCertificate(expired.certificatePem)).toThrowError(invalid);
  });

  it('rechaza un certificado aún no vigente', () => {
    const future = makePemFixture({ notBefore: new Date(Date.now() + 86_400_000), notAfter: new Date(Date.now() + 400 * 86_400_000) });
    expect(() => parseCertificate(future.certificatePem)).toThrowError(invalid);
  });

  it('rechaza un certificado en DER (sin cabecera PEM)', () => {
    const der = new X509Certificate(good.certificatePem).raw.toString('latin1');
    expect(() => parseCertificate(der)).toThrowError(invalid);
  });

  it('usa el primer certificado de un PEM con varios', () => {
    const second = makePemFixture({ cn: 'Otro Certificado' });
    expect(parseCertificate(good.certificatePem + second.certificatePem).subject).toContain('Firmante de Prueba');
  });

  it('rechaza un PEM que excede el tope de 16 KB', () => {
    expect(() => parseCertificate(good.certificatePem + 'A'.repeat(20_000))).toThrowError(invalid);
  });

  it('rechaza texto que no es un certificado aunque tenga cabecera', () => {
    expect(() => parseCertificate('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n')).toThrowError(invalid);
  });

  it('el mensaje de error no incluye el contenido recibido', () => {
    let caught: unknown;
    try {
      parseCertificate('-----BEGIN CERTIFICATE-----\nSECRETO-DE-PRUEBA\n-----END CERTIFICATE-----\n');
    } catch (e) {
      caught = e;
    }
    expect(JSON.stringify(caught) + String((caught as Error).message)).not.toContain('SECRETO-DE-PRUEBA');
  });
});
