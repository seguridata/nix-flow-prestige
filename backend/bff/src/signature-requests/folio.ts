/**
 * Folio corto de una solicitud de firma: consecutivo por empresa que asigna la base al insertar (disparador de la
 * migración 20261218120000_folio_por_empresa). Se muestra como PRS-000156: prefijo fijo de la plataforma y seis dígitos
 * (crece solo si una empresa pasa de 999 999 solicitudes).
 */
export const FOLIO_PREFIX = 'PRS';

export function formatFolio(folio: number | null | undefined): string | null {
  if (folio == null || !Number.isInteger(folio) || folio < 1) return null;
  return `${FOLIO_PREFIX}-${String(folio).padStart(6, '0')}`;
}

/** Acepta «PRS-000156», «prs156», «000156» o «156» y devuelve 156; cualquier otra cosa, null. */
export function parseFolio(text: string | null | undefined): number | null {
  const m = /^\s*(?:prs[\s-]*)?0*(\d{1,9})\s*$/i.exec(text ?? '');
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}
