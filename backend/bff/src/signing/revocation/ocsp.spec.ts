import { X509Certificate } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocalOcsp, type LocalOcsp } from './local-ocsp.fixture';
import { authorityInfoAccess, checkRevocation, parseOcspResponse } from './ocsp';

describe('evidencia OCSP al firmar', () => {
  let ocsp: LocalOcsp;
  beforeAll(async () => {
    ocsp = await startLocalOcsp();
  }, 60_000);
  afterAll(async () => {
    await ocsp?.close();
  });

  it('lee las URL de la extensión AIA', () => {
    const aia = authorityInfoAccess(new X509Certificate(ocsp.issue('Ana')));
    expect(aia.ocsp[0]).toMatch(/\/ocsp$/);
    expect(aia.caIssuers[0]).toMatch(/\/ca\.der$/);
  });

  it('certificado vigente: «good», con la respuesta firmada por un responder autorizado por la AC', async () => {
    const leaf = ocsp.issue('Ana Vigente');
    const r = await checkRevocation(leaf, [ocsp.caPem]);
    expect(r.method).toBe('OCSP');
    if (r.method !== 'OCSP') return;
    expect(r.status).toBe('good');
    expect(r.signatureVerified).toBe(true);
    expect(r.responder).toContain('Responder OCSP de pruebas');
    expect(r.certificateSerial).toBe(new X509Certificate(leaf).serialNumber.toLowerCase());
    expect(Date.parse(r.thisUpdate)).not.toBeNaN();
    // La respuesta guardada se puede volver a comprobar sin red.
    const again = parseOcspResponse(Buffer.from(r.response, 'base64'), new X509Certificate(leaf), new X509Certificate(ocsp.caPem));
    expect(again.status).toBe('good');
    expect(again.signatureVerified).toBe(true);
  });

  it('certificado revocado: «revoked» con su fecha', async () => {
    const leaf = ocsp.issue('Beto Revocado', { revoked: true });
    const r = await checkRevocation(leaf, [ocsp.caPem]);
    expect(r.method).toBe('OCSP');
    if (r.method !== 'OCSP') return;
    expect(r.status).toBe('revoked');
    expect(r.revokedAt).toBeTruthy();
  });

  it('sin la AC en la cadena: la baja de «CA Issuers»', async () => {
    const r = await checkRevocation(ocsp.issue('Caro Sin Cadena'));
    expect(r.method).toBe('OCSP');
    if (r.method === 'OCSP') expect(r.status).toBe('good');
  });

  it('certificado sin AIA: lo dice, no inventa', async () => {
    const r = await checkRevocation(ocsp.issue('Dani Sin AIA', { aia: false }), [ocsp.caPem]);
    expect(r).toMatchObject({ method: 'NONE', reason: expect.stringContaining('no publica servicio OCSP') });
  });

  it('una respuesta alterada ya no verifica', async () => {
    const leaf = ocsp.issue('Eva Alterada');
    const r = await checkRevocation(leaf, [ocsp.caPem]);
    if (r.method !== 'OCSP') throw new Error('se esperaba OCSP');
    const bytes = Buffer.from(r.response, 'base64');
    // Cambia un byte de producedAt (dentro de lo firmado): la firma deja de verificar.
    const at = bytes.indexOf(Buffer.from(r.producedAt.slice(0, 4)));
    bytes[at + 3] = bytes[at + 3] === 0x30 ? 0x31 : 0x30;
    const parsed = parseOcspResponse(bytes, new X509Certificate(leaf), new X509Certificate(ocsp.caPem));
    expect(parsed.signatureVerified).toBe(false);
  });
});
