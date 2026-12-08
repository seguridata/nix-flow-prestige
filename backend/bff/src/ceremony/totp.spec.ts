import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, otpauthUri, totpAt, verifyTotp } from './totp';

// Vectores oficiales: RFC 4226 apéndice D (HOTP) y RFC 6238 apéndice B (TOTP, SHA1, 8 dígitos → los 6 finales).
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('TOTP (RFC 6238 / RFC 4226)', () => {
  it('HOTP coincide con los vectores del RFC 4226', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, i) => expect(hotp(RFC_SECRET, BigInt(i))).toBe(code));
  });

  it('TOTP coincide con los vectores del RFC 6238 (SHA1)', () => {
    // RFC 6238: T=59 → 94287082, T=1111111109 → 07081804, T=1234567890 → 89005924, T=2000000000 → 69279037
    expect(totpAt(RFC_SECRET, 59_000)).toBe('287082');
    expect(totpAt(RFC_SECRET, 1_111_111_109_000)).toBe('081804');
    expect(totpAt(RFC_SECRET, 1_234_567_890_000)).toBe('005924');
    expect(totpAt(RFC_SECRET, 2_000_000_000_000)).toBe('279037');
  });

  it('base32 ida y vuelta (RFC 4648)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Decode(base32Encode(RFC_SECRET)).equals(RFC_SECRET)).toBe(true);
  });

  it('acepta ±1 paso y rechaza fuera de ventana, formato inválido y pasos ya usados', () => {
    const at = 1_700_000_000_000;
    const code = totpAt(RFC_SECRET, at);
    const step = verifyTotp(RFC_SECRET, code, { atMs: at });
    expect(step).not.toBeNull();
    expect(verifyTotp(RFC_SECRET, code, { atMs: at + 30_000 })).toBe(step);
    expect(verifyTotp(RFC_SECRET, code, { atMs: at + 95_000 })).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', { atMs: at })).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, { atMs: at, afterStep: step })).toBeNull();
  });

  it('arma el URI otpauth que leen las apps autenticadoras', () => {
    const uri = otpauthUri({ secret: RFC_SECRET, issuer: 'Prestige', account: 'ana@seguridata.com' });
    expect(uri).toMatch(/^otpauth:\/\/totp\/Prestige:ana%40seguridata\.com\?/);
    expect(uri).toContain(`secret=${base32Encode(RFC_SECRET)}`);
    expect(uri).toContain('period=30');
  });
});
