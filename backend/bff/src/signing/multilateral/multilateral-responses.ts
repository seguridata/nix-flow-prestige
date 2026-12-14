/**
 * ÚNICO lugar que interpreta las respuestas del servicio de firma avanzada.
 *
 * Formas confirmadas contra el servicio real (feb.seguridata.com/ssignrest16, dic 2026):
 *  - login (`POST /user`): `{ userName, email, enabled, token: "Bearer <jwt>" }`.
 *  - crear (`POST /multilateral/`): `{ multilateralId: <número>, hexHash, hash }` (hash del documento).
 *  - getHash: `{ hexHash: "<64 hex MAYÚSCULAS>", hash: "<base64>" }`: lo que firma ESTE firmante.
 *  - update: una evidencia `{ sequence, data, evidenceType: "TSP", ... }` (sello de tiempo de la firma).
 *  - finalize/{id}/false: arreglo de evidencias: `PDF` (el PDF con las firmas incrustadas) y `NOM2016` (constancia
 *    NOM-151). `data` viene en base64 aunque la evidencia diga `base64: false`. Repetirlo sobre un proceso cerrado
 *    devuelve las mismas evidencias.
 *  - status: `{ documentStatus: "INITIATED" | "CLOSED" }`; no trae el PDF.
 *  - errores: HTTP 400 `{ errorCode, errorMessage }`.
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

/** El servicio devuelve el id como número; se guarda como texto. */
export function parseCreate(body: unknown): string {
  const value = obj(body).multilateralId;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  throw new UnexpectedResponseError('Falta multilateralId');
}

/** Hash a firmar (32 bytes): `hexHash` en hexadecimal o, si falta, `hash` en base64. */
export function parseHash(body: unknown): Buffer {
  const hex = obj(body).hexHash;
  const bytes =
    typeof hex === 'string' && /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : Buffer.from(text(body, 'hash'), 'base64');
  if (bytes.length !== 32) throw new UnexpectedResponseError('El hash no mide 32 bytes');
  return bytes;
}

/**
 * Paso 5. El servicio responde con la evidencia (TSP) de la firma registrada; un 200 con `error`, `errors`,
 * `errorMessage` o un estado de falla no debe darse por una firma registrada.
 */
export function parseUpdate(body: unknown): void {
  const root = obj(body);
  const errors = root.errors;
  const status = typeof root.status === 'string' ? root.status.toUpperCase() : '';
  if (root.error || root.errorMessage || (Array.isArray(errors) && errors.length > 0) || /FAIL|ERR|RECHAZ/.test(status)) {
    throw new UnexpectedResponseError('El servicio no registró la firma');
  }
}

/** Bytes de la primera evidencia `type` del arreglo que devuelve `finalize` que pase `accept`. */
function evidence(body: unknown, type: string, accept: (bytes: Buffer) => boolean): Buffer | undefined {
  if (!Array.isArray(body)) return undefined;
  for (const item of body) {
    const e = obj(item);
    if (e.evidenceType !== type || typeof e.data !== 'string' || !e.data) continue;
    const bytes = Buffer.from(e.data, 'base64');
    if (accept(bytes)) return bytes;
  }
  return undefined;
}

/**
 * `signedPdf`: el PDF con las firmas incrustadas. `nom151`: la constancia NOM-151 (evidencia `NOM2016`), un
 * TimeStampResp RFC 3161 en DER cuyo hash sellado es el SHA-256 de ese PDF.
 */
export function parseFinalize(body: unknown): { signedPdf?: Buffer; nom151?: Buffer } {
  const signedPdf = evidence(body, 'PDF', (b) => b.subarray(0, 5).toString('latin1') === '%PDF-');
  const nom151 = evidence(body, 'NOM2016', (b) => b[0] === 0x30);
  return { ...(signedPdf ? { signedPdf } : {}), ...(nom151 ? { nom151 } : {}) };
}

export function parseStatus(body: unknown): { state: MultilateralState } {
  const raw = obj(body).documentStatus;
  if (typeof raw !== 'string' || !raw) throw new UnexpectedResponseError('Falta el estado');
  const value = raw.toUpperCase();
  // Confirmados: INITIATED (abierto) y CLOSED (finalizado). Otros se interpretan por su nombre.
  const state: MultilateralState = /FAIL|ERR|CANCEL|RECHAZ|REVOK/.test(value)
    ? 'FAILED'
    : /CLOSED|FINAL|COMPLET|FIRMAD|SIGNED|DONE/.test(value)
      ? 'COMPLETED'
      : 'PENDING';
  return { state };
}
