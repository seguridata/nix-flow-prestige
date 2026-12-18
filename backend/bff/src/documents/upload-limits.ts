/**
 * Límites de la subida de documentos.
 *
 * - `DOCUMENT_MAX_MB` (por defecto 25, de 1 a 200): tope del PDF, igual por subida directa o por partes.
 * - Partes de 4 000 000 bytes: la web vive en Vercel y su proxy `/api/bff` no acepta peticiones de más de 4.5 MB
 *   (responde 413 FUNCTION_PAYLOAD_TOO_LARGE antes de llegar aquí). Por eso un PDF mayor viaja en partes.
 */
export const DEFAULT_DOCUMENT_MAX_MB = 25;
export const UPLOAD_PART_BYTES = 4_000_000;

export function documentMaxMb(raw: string | undefined = process.env.DOCUMENT_MAX_MB): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(200, Math.floor(n)) : DEFAULT_DOCUMENT_MAX_MB;
}

export const DOCUMENT_MAX_BYTES = documentMaxMb() * 1024 * 1024;

export const tooLargeMessage = (maxBytes: number = DOCUMENT_MAX_BYTES) =>
  `El archivo pasa del tamaño máximo permitido (${Math.round(maxBytes / (1024 * 1024))} MB).`;
