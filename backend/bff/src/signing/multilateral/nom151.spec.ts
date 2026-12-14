import { createHash } from 'node:crypto';
import forge from 'node-forge';
import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/nom151-constancia.json';
import { nom151Proof } from './nom151';

const constancia = Buffer.from(fixture.constanciaBase64, 'base64');
const pdfHash = Buffer.from(fixture.signedPdfSha256, 'hex');

describe('nom151Proof (constancia real de SeguriSign)', () => {
  it('acepta la constancia que sella el PDF firmado y arma la prueba para el manifiesto', () => {
    const out = nom151Proof(constancia, pdfHash, fixture.processId);
    expect('proof' in out).toBe(true);
    if (!('proof' in out)) return;
    expect(out.proof.kind).toBe('NOM151_CONSTANCIA');
    expect(out.proof.sha256).toBe(createHash('sha256').update(constancia).digest('hex'));
    expect(out.proof.data).toMatchObject({
      provider: 'seguridata-segurisign',
      multilateralProcessId: fixture.processId,
      policy: expect.stringMatching(/^2\.16\.484\./),
      sealedSha256: fixture.signedPdfSha256,
      signatureVerified: true,
      genTime: '2026-12-14T15:16:48.000Z',
      constancia: fixture.constanciaBase64,
    });
  });

  it('rechaza la constancia si el PDF no es el sellado', () => {
    const out = nom151Proof(constancia, createHash('sha256').update('otro pdf').digest(), fixture.processId);
    expect(out).toMatchObject({ rejected: expect.stringContaining('no coincide') });
  });

  it('rechaza una constancia alterada', () => {
    const tampered = Buffer.from(constancia);
    tampered[tampered.length - 10] = tampered[tampered.length - 10]! ^ 0xff;
    expect('rejected' in nom151Proof(tampered, pdfHash, fixture.processId)).toBe(true);
  });

  it('rechaza una respuesta no concedida y basura', () => {
    const { asn1 } = forge;
    const root = asn1.fromDer(forge.util.createBuffer(constancia.toString('binary')));
    const status = ((root.value as forge.asn1.Asn1[])[0]!.value as forge.asn1.Asn1[])[0]!;
    status.value = String.fromCharCode(2); // rejection
    const denied = Buffer.from(asn1.toDer(root).getBytes(), 'binary');
    expect(nom151Proof(denied, pdfHash, fixture.processId)).toMatchObject({ rejected: 'La constancia no fue concedida' });
    expect('rejected' in nom151Proof(Buffer.from('basura'), pdfHash, fixture.processId)).toBe(true);
  });
});
