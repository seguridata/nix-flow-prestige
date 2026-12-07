import { createHash, createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto';

/**
 * Firma SSH en el formato SSHSIG de OpenSSH (PROTOCOL.sshsig), la que produce
 * `ssh-keygen -Y sign -f <llave> -n <namespace> <archivo>`. Se verifica aquí sin dependencias, con `node:crypto`.
 *
 * Tipos admitidos: ssh-ed25519, ssh-rsa (firmas rsa-sha2-256 / rsa-sha2-512; la vieja `ssh-rsa` con SHA-1 se
 * rechaza) y ecdsa-sha2-nistp256/384/521. Las llaves de seguridad FIDO (`sk-*`) se rechazan por ahora: su firma
 * incluye banderas y contador del autenticador que exigen otra verificación.
 */
export const SSHSIG_NAMESPACE = 'prestige-firma@seguridata';
const MAGIC = Buffer.from('SSHSIG');

export type SshKeyAlgorithm =
  | 'ssh-ed25519'
  | 'ssh-rsa'
  | 'ecdsa-sha2-nistp256'
  | 'ecdsa-sha2-nistp384'
  | 'ecdsa-sha2-nistp521';

const SUPPORTED: SshKeyAlgorithm[] = [
  'ssh-ed25519',
  'ssh-rsa',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
];

export class SshSigError extends Error {}

class Reader {
  private offset = 0;
  constructor(private readonly buf: Buffer) {}
  bytes(n: number): Buffer {
    if (n < 0 || this.offset + n > this.buf.length) throw new SshSigError('Estructura SSH truncada');
    const out = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }
  uint32(): number {
    return this.bytes(4).readUInt32BE(0);
  }
  string(): Buffer {
    return this.bytes(this.uint32());
  }
  text(): string {
    return this.string().toString('utf8');
  }
  done(): boolean {
    return this.offset === this.buf.length;
  }
}

function sshString(value: Buffer | string): Buffer {
  const body = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
}

/** mpint de SSH → bytes sin signo y sin ceros a la izquierda. */
function unsignedInt(mpint: Buffer): Buffer {
  let i = 0;
  while (i < mpint.length - 1 && mpint[i] === 0) i++;
  return mpint.subarray(i);
}

export interface ParsedSshPublicKey {
  algorithm: SshKeyAlgorithm;
  /** Blob binario de la llave (lo que va en base64 en la línea OpenSSH). */
  blob: Buffer;
  /** `ssh-ed25519 AAAA…` sin comentario. */
  line: string;
  /** `SHA256:…` como `ssh-keygen -lf`. */
  fingerprint: string;
  key: KeyObject;
}

const CURVES: Record<string, { crv: string; size: number; hash: 'sha256' | 'sha384' | 'sha512' }> = {
  nistp256: { crv: 'P-256', size: 32, hash: 'sha256' },
  nistp384: { crv: 'P-384', size: 48, hash: 'sha384' },
  nistp521: { crv: 'P-521', size: 66, hash: 'sha512' },
};

export function fingerprintOf(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

/** Interpreta el blob binario de una llave pública SSH. */
export function parsePublicKeyBlob(blob: Buffer): ParsedSshPublicKey {
  const r = new Reader(blob);
  const algorithm = r.text();
  if (algorithm.startsWith('sk-')) {
    throw new SshSigError('Las llaves de seguridad FIDO (sk-*) todavía no se admiten para firmar');
  }
  if (!SUPPORTED.includes(algorithm as SshKeyAlgorithm)) {
    throw new SshSigError(`Tipo de llave SSH no admitido: ${algorithm}`);
  }
  let key: KeyObject;
  if (algorithm === 'ssh-ed25519') {
    const pk = r.string();
    if (pk.length !== 32) throw new SshSigError('Llave ed25519 inválida');
    key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pk.toString('base64url') }, format: 'jwk' });
  } else if (algorithm === 'ssh-rsa') {
    const e = unsignedInt(r.string());
    const n = unsignedInt(r.string());
    if (n.length * 8 < 2048) throw new SshSigError('La llave RSA debe tener al menos 2048 bits');
    key = createPublicKey({ key: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') }, format: 'jwk' });
  } else {
    const curveName = r.text();
    const curve = CURVES[curveName];
    if (!curve || algorithm !== `ecdsa-sha2-${curveName}`) throw new SshSigError('Curva ECDSA no admitida');
    const q = r.string();
    if (q[0] !== 0x04 || q.length !== 1 + 2 * curve.size) throw new SshSigError('Punto ECDSA inválido (se espera sin comprimir)');
    key = createPublicKey({
      key: {
        kty: 'EC',
        crv: curve.crv,
        x: q.subarray(1, 1 + curve.size).toString('base64url'),
        y: q.subarray(1 + curve.size).toString('base64url'),
      },
      format: 'jwk',
    });
  }
  if (!r.done()) throw new SshSigError('La llave SSH trae datos de más');
  return {
    algorithm: algorithm as SshKeyAlgorithm,
    blob,
    line: `${algorithm} ${blob.toString('base64')}`,
    fingerprint: fingerprintOf(blob),
    key,
  };
}

/** Interpreta una línea OpenSSH (`ssh-ed25519 AAAA… comentario`). */
export function parsePublicKeyLine(line: string): ParsedSshPublicKey {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 2) throw new SshSigError('Pega la llave pública completa (p. ej. el contenido de id_ed25519.pub)');
  const [type, b64] = parts;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new SshSigError('La llave pública no está en base64');
  const parsed = parsePublicKeyBlob(Buffer.from(b64, 'base64'));
  if (parsed.algorithm !== type) throw new SshSigError('El tipo declarado no coincide con la llave');
  return parsed;
}

function verifyRaw(pub: ParsedSshPublicKey, data: Buffer, sigBlob: Buffer): boolean {
  const r = new Reader(sigBlob);
  const format = r.text();
  const sig = r.string();
  if (!r.done()) return false;
  if (pub.algorithm === 'ssh-ed25519') {
    return format === 'ssh-ed25519' && sig.length === 64 && cryptoVerify(null, data, pub.key, sig);
  }
  if (pub.algorithm === 'ssh-rsa') {
    const hash = format === 'rsa-sha2-512' ? 'sha512' : format === 'rsa-sha2-256' ? 'sha256' : null;
    if (!hash) return false; // `ssh-rsa` (SHA-1) no se acepta
    return cryptoVerify(hash, data, pub.key, sig);
  }
  if (format !== pub.algorithm) return false;
  const curve = CURVES[pub.algorithm.replace('ecdsa-sha2-', '')];
  const rs = new Reader(sig);
  const rInt = unsignedInt(rs.string());
  const sInt = unsignedInt(rs.string());
  if (!rs.done() || rInt.length > curve.size || sInt.length > curve.size) return false;
  const p1363 = Buffer.concat([Buffer.alloc(curve.size - rInt.length), rInt, Buffer.alloc(curve.size - sInt.length), sInt]);
  return cryptoVerify(curve.hash, data, { key: pub.key, dsaEncoding: 'ieee-p1363' }, p1363);
}

export interface SshSignatureCheck {
  publicKey: ParsedSshPublicKey;
  namespace: string;
  hashAlgorithm: 'sha256' | 'sha512';
}

/** Quita la armadura `-----BEGIN SSH SIGNATURE-----` y devuelve el blob. */
export function dearmor(armored: string): Buffer {
  const m = armored.trim().match(/^-----BEGIN SSH SIGNATURE-----\s+([A-Za-z0-9+/=\s]+?)\s+-----END SSH SIGNATURE-----$/);
  if (!m) throw new SshSigError('La firma debe ser el contenido completo del archivo .sig (BEGIN/END SSH SIGNATURE)');
  return Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
}

/**
 * Verifica una firma SSHSIG sobre `message`. Lanza `SshSigError` con un motivo legible si no vale. Exige el
 * namespace esperado (una firma hecha para git u otro uso no sirve aquí).
 */
export function verifySshSignature(armored: string, message: Buffer, expectedNamespace = SSHSIG_NAMESPACE): SshSignatureCheck {
  const r = new Reader(dearmor(armored));
  if (!r.bytes(6).equals(MAGIC)) throw new SshSigError('No es una firma SSHSIG');
  const version = r.uint32();
  if (version !== 1) throw new SshSigError(`Versión SSHSIG no admitida: ${version}`);
  const publicKey = parsePublicKeyBlob(r.string());
  const namespace = r.text();
  const reserved = r.string();
  const hashAlgorithm = r.text();
  const signature = r.string();
  if (!r.done()) throw new SshSigError('La firma trae datos de más');
  if (namespace !== expectedNamespace) {
    throw new SshSigError(`La firma se hizo para el namespace «${namespace}»; usa -n ${expectedNamespace}`);
  }
  if (hashAlgorithm !== 'sha256' && hashAlgorithm !== 'sha512') {
    throw new SshSigError(`Algoritmo de hash no admitido: ${hashAlgorithm}`);
  }
  const digest = createHash(hashAlgorithm).update(message).digest();
  const signed = Buffer.concat([MAGIC, sshString(namespace), sshString(reserved), sshString(hashAlgorithm), sshString(digest)]);
  if (!verifyRaw(publicKey, signed, signature)) throw new SshSigError('La firma SSH no corresponde al mensaje o a la llave');
  return { publicKey, namespace, hashAlgorithm };
}

/**
 * Mensaje exacto que firma el firmante: amarra la solicitud, el firmante y el hash del PDF congelado. Termina en
 * salto de línea para que guardarlo en un archivo de texto no cambie los bytes.
 */
export function sshSigningMessage(params: { signatureRequestId: string; signerId: string; documentHash: string }): string {
  return [
    'prestige-firma:v1',
    `solicitud:${params.signatureRequestId}`,
    `firmante:${params.signerId}`,
    `sha256:${params.documentHash}`,
    '',
  ].join('\n');
}
