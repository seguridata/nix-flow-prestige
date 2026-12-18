import { PDFFont, PDFPage, rgb } from 'pdf-lib';

/**
 * Leyenda del recuadro de firma: quién firmó, cuándo (hora de la Ciudad de México), con qué tipo de firma y qué
 * verificaciones, la razón y la huella SHA-256 del documento que vio. Es lo mínimo para que el PDF impreso se pueda
 * cotejar contra el certificado de evidencia sin abrir nada más.
 */
export interface SignatureLegend {
  name: string;
  at: Date;
  method: string;
  /** Verificaciones gastadas en este paso (`OTP:EMAIL`, `OTP:TOTP`, `PASSKEY`…). */
  verifiedBy?: string[];
  /** SHA-256 (hex) del PDF que se presentó para firmar. */
  documentHash: string;
  reason?: string;
  /** Línea extra (p. ej. el certificado de la firma digital). */
  extra?: string;
}

const VERIFIED_LABELS: Record<string, string> = {
  'OTP:EMAIL': 'código por correo',
  'OTP:TOTP': 'código de app autenticadora',
  PASSKEY: 'passkey',
  ID_SCAN: 'INE',
};

/** Razón por defecto; se cambia con `SIGNATURE_REASON`. */
export function signatureReason(env: NodeJS.ProcessEnv = process.env): string {
  return env.SIGNATURE_REASON?.trim() || 'Consentimiento y aceptación del contenido';
}

/** «2026-12-16 17:56:30 (CDMX)». */
export function mexicoCityStamp(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '00';
  return `${p('year')}-${p('month')}-${p('day')} ${p('hour') === '24' ? '00' : p('hour')}:${p('minute')}:${p('second')} (CDMX)`;
}

/** Texto WinAnsi seguro para las fuentes estándar de PDF. */
function winAnsi(s: string): string {
  return s
    .normalize('NFC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D«»]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');
}

export function legendLines(legend: SignatureLegend): { text: string; strong?: boolean; mono?: boolean }[] {
  const checks = (legend.verifiedBy ?? []).map((v) => VERIFIED_LABELS[v] ?? v.toLowerCase());
  return [
    { text: `Firmado por: ${legend.name.slice(0, 60)}`, strong: true },
    { text: `Fecha: ${mexicoCityStamp(legend.at)}` },
    { text: `Tipo de firma: ${legend.method}${checks.length ? ` + ${checks.join(', ')}` : ''}` },
    ...(legend.extra ? [{ text: legend.extra }] : []),
    { text: `Razón: ${legend.reason ?? signatureReason()}` },
    { text: 'SHA-256 del documento:' },
    { text: legend.documentHash.slice(0, 32), mono: true },
    { text: legend.documentHash.slice(32), mono: true },
  ];
}

/**
 * Dibuja la leyenda dentro de un rectángulo, con el tamaño de letra que quepa (entre 3.6 y 6.5 pt). Devuelve false si
 * el espacio es demasiado chico para que se lea; entonces no dibuja nada.
 */
export function drawLegend(
  page: PDFPage,
  legend: SignatureLegend,
  rect: { x: number; y: number; w: number; h: number },
  fonts: { regular: PDFFont; bold: PDFFont; mono: PDFFont },
): boolean {
  const lines = legendLines(legend).map((l) => ({ ...l, text: winAnsi(l.text) }));
  const fontOf = (l: { strong?: boolean; mono?: boolean }) => (l.mono ? fonts.mono : l.strong ? fonts.bold : fonts.regular);
  let size = Math.min(6.5, rect.h / (lines.length * 1.22));
  for (const l of lines) {
    const w = fontOf(l).widthOfTextAtSize(l.text, size);
    if (w > rect.w) size = Math.min(size, (size * rect.w) / w);
  }
  if (size < 3.6) return false;
  const leading = size * 1.22;
  let ty = rect.y + rect.h - size;
  for (const l of lines) {
    page.drawText(l.text, {
      x: rect.x,
      y: ty,
      size,
      font: fontOf(l),
      color: l.strong ? rgb(0.1, 0.1, 0.1) : rgb(0.3, 0.33, 0.36),
    });
    ty -= leading;
  }
  return true;
}
