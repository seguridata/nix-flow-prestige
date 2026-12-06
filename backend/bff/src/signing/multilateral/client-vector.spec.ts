import { X509Certificate, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import vector from './__fixtures__/client-vector.json';
import { verifyDetachedPkcs7 } from './pkcs7-verify';

/**
 * Contrato entre el navegador y el BFF: `client-vector.json` lo generó `frontend/web/libs/multilateral-sign.ts` con
 * una llave desechable que no se guardó (solo hay datos públicos: certificado, hash y PKCS#7). El verificador del
 * BFF debe aceptar lo que arma el navegador. También se comprobó a mano con `openssl cms -verify`.
 */
const certificateDer = new X509Certificate(vector.certificatePem).raw;
const pkcs7 = Buffer.from(vector.pkcs7Base64, 'base64');
const hash = Buffer.from(vector.hashHex, 'hex');

describe('vector generado por el navegador', () => {
  it('no contiene material privado', () => {
    expect(JSON.stringify(vector)).not.toMatch(/PRIVATE KEY/);
  });

  it('el hash es el SHA-256 del contenido', () => {
    expect(createHash('sha256').update(vector.content).digest('hex')).toBe(vector.hashHex);
  });

  it('el verificador del BFF acepta el PKCS#7 que arma el navegador', () => {
    expect(() => verifyDetachedPkcs7(pkcs7, hash, certificateDer)).not.toThrow();
  });

  it('lo rechaza si el hash pedido fuera otro', () => {
    expect(() => verifyDetachedPkcs7(pkcs7, Buffer.from('00'.repeat(32), 'hex'), certificateDer)).toThrowError(
      expect.objectContaining({ status: 400, response: expect.objectContaining({ error: 'INVALID_SIGNATURE' }) }),
    );
  });

  it('lo rechaza si se altera un byte de la firma', () => {
    const tampered = Buffer.from(pkcs7);
    tampered[tampered.length - 7] = tampered[tampered.length - 7]! ^ 0xff;
    expect(() => verifyDetachedPkcs7(tampered, hash, certificateDer)).toThrowError(expect.objectContaining({ status: 400 }));
  });
});
