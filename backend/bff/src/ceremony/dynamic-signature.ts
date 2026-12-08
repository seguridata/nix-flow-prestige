import { constants, createCipheriv, createHash, createPublicKey, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { BadRequestException } from '@nestjs/common';

/**
 * Firma manuscrita dinámica: además del PNG, el navegador manda el trazo con su dinámica (posición, tiempo y
 * presión de cada punto, por trazo). Formato propio y documentado `prestige-dynsig/v1` (canales X, Y, T, P; ver
 * `MasterPlan/FIRMA-DINAMICA.md`). NO es el binario ISO/IEC 19794-7: esa norma es de pago y sin su texto no se codifica.
 *
 * Los datos biométricos se CIFRAN para una llave de custodia (RSA-OAEP-256 envolviendo AES-256-GCM) cuya llave
 * privada guarda SeguriData fuera de línea para un peritaje; Prestige solo tiene la pública. El sobre cifrado se
 * incrusta en el PDF como archivo adjunto y su hash entra al manifiesto de evidencia.
 */
export const DYNSIG_FORMAT = 'prestige-dynsig/v1';
const MAX_STROKES = 60;
const MAX_POINTS = 20_000;

export interface DynamicSignatureData {
  format: typeof DYNSIG_FORMAT;
  canvas: { width: number; height: number; devicePixelRatio: number };
  pointerType: 'mouse' | 'pen' | 'touch' | 'unknown';
  /** Cada trazo: lista de [x, y, t, p] — x/y en px CSS del lienzo, t en ms desde el primer punto, p en 0..1. */
  strokes: { points: [number, number, number, number][] }[];
  capturedAt: string;
}

export interface DynamicSignatureStats {
  strokeCount: number;
  pointCount: number;
  durationMs: number;
  hasPressure: boolean;
  pointerType: DynamicSignatureData['pointerType'];
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Valida y normaliza lo que manda el navegador. Lanza 400 con el motivo. */
export function parseDynamicSignature(raw: string | undefined): DynamicSignatureData | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new BadRequestException('El trazo dinámico no es JSON válido');
  }
  const v = value as Partial<DynamicSignatureData>;
  if (v?.format !== DYNSIG_FORMAT) throw new BadRequestException(`El trazo dinámico debe tener format=${DYNSIG_FORMAT}`);
  if (!v.canvas || !finite(v.canvas.width) || !finite(v.canvas.height) || !finite(v.canvas.devicePixelRatio)) {
    throw new BadRequestException('El trazo dinámico no trae el tamaño del lienzo');
  }
  if (!Array.isArray(v.strokes) || !v.strokes.length || v.strokes.length > MAX_STROKES) {
    throw new BadRequestException('El trazo dinámico no tiene trazos válidos');
  }
  let total = 0;
  const strokes = v.strokes.map((s) => {
    if (!s || !Array.isArray(s.points) || !s.points.length) throw new BadRequestException('Trazo vacío');
    total += s.points.length;
    if (total > MAX_POINTS) throw new BadRequestException('El trazo dinámico tiene demasiados puntos');
    return {
      points: s.points.map((p) => {
        if (!Array.isArray(p) || p.length !== 4 || !p.every(finite)) throw new BadRequestException('Punto de trazo inválido');
        const [x, y, t, pressure] = p;
        if (t < 0 || pressure < 0 || pressure > 1) throw new BadRequestException('Tiempo o presión fuera de rango');
        return [x, y, t, pressure] as [number, number, number, number];
      }),
    };
  });
  const pointerType = (['mouse', 'pen', 'touch'] as const).includes(v.pointerType as 'mouse') ? (v.pointerType as DynamicSignatureData['pointerType']) : 'unknown';
  return {
    format: DYNSIG_FORMAT,
    canvas: { width: v.canvas.width, height: v.canvas.height, devicePixelRatio: v.canvas.devicePixelRatio },
    pointerType,
    strokes,
    capturedAt: typeof v.capturedAt === 'string' ? v.capturedAt.slice(0, 40) : new Date().toISOString(),
  };
}

export function dynamicStats(data: DynamicSignatureData): DynamicSignatureStats {
  const all = data.strokes.flatMap((s) => s.points);
  const times = all.map((p) => p[2]);
  return {
    strokeCount: data.strokes.length,
    pointCount: all.length,
    durationMs: Math.round(Math.max(...times) - Math.min(...times)),
    // Mouse y muchas pantallas reportan presión constante (0.5): solo cuenta si varía.
    hasPressure: new Set(all.map((p) => p[3])).size > 1,
    pointerType: data.pointerType,
  };
}

/** Llave pública de custodia (PEM en DYNSIG_ESCROW_PUBLIC_KEY o archivo en DYNSIG_ESCROW_PUBLIC_KEY_FILE). */
export function escrowKey(env: NodeJS.ProcessEnv = process.env): { key: KeyObject; kid: string } | null {
  let pem = env.DYNSIG_ESCROW_PUBLIC_KEY?.replace(/\\n/g, '\n').trim();
  const file = env.DYNSIG_ESCROW_PUBLIC_KEY_FILE?.trim();
  if (!pem && file && existsSync(file)) pem = readFileSync(file, 'utf8').trim();
  if (!pem) return null;
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) {
    throw new Error('DYNSIG_ESCROW_PUBLIC_KEY debe ser una llave pública RSA de al menos 3072 bits');
  }
  const spki = key.export({ type: 'spki', format: 'der' });
  return { key, kid: createHash('sha256').update(spki).digest('hex') };
}

export interface DynamicSignatureEnvelope {
  v: 1;
  format: typeof DYNSIG_FORMAT;
  alg: 'RSA-OAEP-256+A256GCM';
  kid: string;
  wrappedKey: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

/** Cifra los datos para la llave de custodia. Devuelve el sobre (JSON) y el hash del texto en claro. */
export function sealDynamicSignature(
  data: DynamicSignatureData,
  escrow: { key: KeyObject; kid: string },
  aad: string,
): { envelope: Buffer; plainSha256: string } {
  const plain = Buffer.from(JSON.stringify(data), 'utf8');
  const dek = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const wrapped = publicEncrypt({ key: escrow.key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, dek);
  dek.fill(0);
  const envelope: DynamicSignatureEnvelope & { aad: string } = {
    v: 1,
    format: DYNSIG_FORMAT,
    alg: 'RSA-OAEP-256+A256GCM',
    kid: escrow.kid,
    aad,
    wrappedKey: wrapped.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
  return { envelope: Buffer.from(JSON.stringify(envelope), 'utf8'), plainSha256: createHash('sha256').update(plain).digest('hex') };
}
