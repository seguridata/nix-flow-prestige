/**
 * ÚNICO lugar que interpreta las respuestas del servicio multilateral.
 *
 * SUPUESTOS: la colección de Postman no trae respuestas de ejemplo. Las formas de
 * abajo se deducen de los scripts de la colección (`token` con prefijo `Bearer `,
 * `multilateralId`, `hash`, `signature`) y de la lógica del flujo; el resto
 * (estado y PDF final) son suposiciones. Se confirman contra un ambiente de
 * pruebas del servicio; ajustar aquí no toca el resto del código.
 */

export type MultilateralState = 'PENDING' | 'COMPLETED' | 'FAILED';

type Json = Record<string, unknown>;

export class UnexpectedResponseError extends Error {}

const obj = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});

function text(body: unknown, key: string): string {
  const value = obj(body)[key];
  if (typeof value !== 'string' || !value) throw new UnexpectedResponseError(`Falta ${key}`);
  return value;
}

/** El token llega como `Bearer <jwt>`; devuelve solo el JWT. */
export function parseLogin(body: unknown): string {
  const token = text(body, 'token');
  return token.startsWith('Bearer ') ? token.slice('Bearer '.length) : token;
}

export function parseCreate(body: unknown): string {
  return text(body, 'multilateralId');
}

/** Hash a firmar: 32 bytes en hexadecimal o en base64. */
export function parseHash(body: unknown): Buffer {
  const value = text(body, 'hash');
  const bytes = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (bytes.length !== 32) throw new UnexpectedResponseError('El hash no mide 32 bytes');
  return bytes;
}

/**
 * Paso 5. Un cuerpo vacío o sin señales de error es correcto; un 200 con `error`, `errors` o un estado de
 * falla no debe darse por una firma registrada.
 */
export function parseUpdate(body: unknown): void {
  const root = obj(body);
  const errors = root.errors;
  const status = typeof root.status === 'string' ? root.status.toUpperCase() : '';
  if (root.error || (Array.isArray(errors) && errors.length > 0) || /FAIL|ERR|RECHAZ/.test(status)) {
    throw new UnexpectedResponseError('El servicio no registró la firma');
  }
}

function pdfFrom(body: unknown): Buffer | undefined {
  const root = obj(body);
  const candidates = [root.document, root.signedDocument, root.data, obj(root.document).data, obj(root.signedDocument).data];
  for (const c of candidates) {
    if (typeof c !== 'string' || !c) continue;
    const bytes = Buffer.from(c, 'base64');
    if (bytes.subarray(0, 4).toString('latin1') === '%PDF') return bytes;
  }
  return undefined;
}

export function parseFinalize(body: unknown): { signedPdf?: Buffer } {
  const signedPdf = pdfFrom(body);
  return signedPdf ? { signedPdf } : {};
}

export function parseStatus(body: unknown): { state: MultilateralState; signedPdf?: Buffer } {
  const raw = obj(body).status ?? obj(body).state;
  if (typeof raw !== 'string') throw new UnexpectedResponseError('Falta el estado');
  const value = raw.toUpperCase();
  const state: MultilateralState = /FAIL|ERR|CANCEL|RECHAZ/.test(value)
    ? 'FAILED'
    : /FINAL|COMPLET|FIRMAD|SIGNED|DONE/.test(value)
      ? 'COMPLETED'
      : 'PENDING';
  const signedPdf = pdfFrom(body);
  return signedPdf ? { state, signedPdf } : { state };
}
