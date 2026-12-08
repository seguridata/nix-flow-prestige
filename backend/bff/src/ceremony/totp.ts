import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP (RFC 6238) sobre HOTP (RFC 4226) con HMAC-SHA1, 6 dígitos y pasos de 30 s: es lo que leen Google
 * Authenticator, Microsoft Authenticator, 1Password, Authy y FreeOTP con un `otpauth://` estándar. Sin dependencias:
 * solo `node:crypto`.
 */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Pasos de tolerancia hacia atrás y hacia adelante (reloj del teléfono desfasado hasta ±30 s). */
export const TOTP_WINDOW = 1;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error('Secreto TOTP con caracteres fuera de base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Secreto nuevo de 160 bits (lo que recomienda RFC 4226 para HMAC-SHA1). */
export function newTotpSecret(): Buffer {
  return randomBytes(20);
}

/** HOTP(K, C) — RFC 4226 §5.3 (truncamiento dinámico). */
export function hotp(secret: Buffer, counter: bigint, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter);
  const mac = createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code =
    ((mac[offset] & 0x7f) << 24) | ((mac[offset + 1] & 0xff) << 16) | ((mac[offset + 2] & 0xff) << 8) | (mac[offset + 3] & 0xff);
  return String(code % 10 ** digits).padStart(digits, '0');
}

export function totpStep(atMs = Date.now()): bigint {
  return BigInt(Math.floor(atMs / 1000 / TOTP_PERIOD_SECONDS));
}

export function totpAt(secret: Buffer, atMs = Date.now()): string {
  return hotp(secret, totpStep(atMs));
}

function sameCode(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Busca el código dentro de la ventana y devuelve el paso que coincidió (para impedir reusarlo), o `null`.
 * `afterStep`: el último paso ya aceptado; un paso igual o anterior no vale (antirreplay).
 */
export function verifyTotp(
  secret: Buffer,
  code: string,
  opts: { atMs?: number; window?: number; afterStep?: bigint | null } = {},
): bigint | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(opts.atMs);
  const window = opts.window ?? TOTP_WINDOW;
  for (let delta = -window; delta <= window; delta++) {
    const step = now + BigInt(delta);
    if (step < 0n) continue;
    if (opts.afterStep != null && step <= opts.afterStep) continue;
    if (sameCode(hotp(secret, step), code)) return step;
  }
  return null;
}

/** URI `otpauth://totp/...` (formato de Google Authenticator, Key Uri Format). */
export function otpauthUri(params: { secret: Buffer; issuer: string; account: string }): string {
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.account)}`;
  const query = new URLSearchParams({
    secret: base32Encode(params.secret),
    issuer: params.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}
