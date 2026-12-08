import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DYNSIG_FORMAT, dynamicStats, escrowKey, parseDynamicSignature, sealDynamicSignature } from './dynamic-signature';

const sample = {
  format: DYNSIG_FORMAT,
  canvas: { width: 480, height: 160, devicePixelRatio: 2 },
  pointerType: 'pen',
  strokes: [
    { points: [[10, 20, 0, 0.3], [12, 22, 8, 0.45], [15, 25, 16, 0.6]] },
    { points: [[40, 30, 300, 0.5], [44, 33, 310, 0.52]] },
  ],
  capturedAt: '2026-12-07T20:00:00.000Z',
};

describe('firma manuscrita dinámica', () => {
  it('valida el formato y calcula la dinámica', () => {
    const data = parseDynamicSignature(JSON.stringify(sample))!;
    expect(dynamicStats(data)).toEqual({ strokeCount: 2, pointCount: 5, durationMs: 310, hasPressure: true, pointerType: 'pen' });
  });

  it('rechaza formatos ajenos, puntos inválidos y presión fuera de rango', () => {
    expect(() => parseDynamicSignature('{"format":"otro"}')).toThrow();
    expect(() => parseDynamicSignature(JSON.stringify({ ...sample, strokes: [{ points: [[1, 2, 3]] }] }))).toThrow();
    expect(() => parseDynamicSignature(JSON.stringify({ ...sample, strokes: [{ points: [[1, 2, 3, 4]] }] }))).toThrow();
    expect(parseDynamicSignature(undefined)).toBeNull();
  });

  it('cifra para la llave de custodia y solo la privada lo abre (RSA-OAEP-256 + AES-256-GCM con AAD)', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
    const escrow = escrowKey({ DYNSIG_ESCROW_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString() })!;
    const data = parseDynamicSignature(JSON.stringify(sample))!;
    const { envelope, plainSha256 } = sealDynamicSignature(data, escrow, 'req-1|ana');
    const env = JSON.parse(envelope.toString());
    expect(env.kid).toBe(escrow.kid);
    expect(envelope.toString()).not.toContain('0.45');
    const dek = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(env.wrappedKey, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(env.iv, 'base64'));
    decipher.setAAD(Buffer.from(env.aad));
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(env.ciphertext, 'base64')), decipher.final()]);
    expect(JSON.parse(plain.toString()).strokes[0].points[1]).toEqual([12, 22, 8, 0.45]);
    expect(plainSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('exige RSA ≥ 3072 para la custodia', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() => escrowKey({ DYNSIG_ESCROW_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString() })).toThrow(/3072/);
    expect(escrowKey({})).toBeNull();
  });
});
