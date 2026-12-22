import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb, type RGB } from 'pdf-lib';
import QRCode from 'qrcode';
import type { TimestampDescription } from './timestamp-describe';
import type { RevocationResult } from '../signing/revocation/ocsp';

/**
 * Certificado de evidencia: la versión legible del expediente probatorio, para personas (abogados, auditores, el
 * firmante). Todo lo que muestra sale del manifiesto firmado y de las pruebas guardadas; nada se calcula aquí ni se
 * inventa. El manifiesto va adjunto DENTRO del PDF, así el certificado se puede verificar aunque viaje solo.
 */
export interface CertificateSigner {
  signerId: string;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  method?: string | null;
  signedAt: string;
  algorithm?: string;
  provider?: string;
  signatureHash: string;
  certificate?: Record<string, unknown>;
  revocation?: RevocationResult;
  eventTimestamp?: { provider: string; tokenHash: string; issuedAt: string; detail?: TimestampDescription | null };
}

export interface CertificateCeremony {
  kind: string;
  signerId: string;
  at: string;
  sha256?: string;
  data: Record<string, unknown>;
}

export interface CertificateEvent {
  at: string;
  action: string;
  actorId: string;
  actorName?: string | null;
  hash?: string | null;
  prevHash?: string | null;
}

export interface CertificateConstancia {
  fileName: string;
  sealedSha256: string;
  sealedObject?: string;
  signatureVerified?: boolean;
  detail: TimestampDescription | null;
}

export interface EvidenceCertificateInput {
  tenantName: string;
  document: { filename: string; caseTitle?: string | null };
  request: { requestedByName?: string | null; createdAt?: string | null; /** PRS-000156, ya formateado. */ folio?: string | null };
  manifest: {
    manifestId: string;
    signatureRequestId: string;
    documentId: string;
    documentVersion: number;
    signingOrder: string;
    originalHash: string;
    presentedHash: string;
    signedHash: string;
    packageHash: string;
    manifestHash?: string | null;
    manifestSigningKeyId?: string | null;
    manifestSigned: boolean;
    createdAt: string;
    chainOfCustody: { action: string; actorId: string; at: string; hashAfter: string }[];
    consentRecords: { signerId: string; acceptedAt: string; ipHash?: string | null; textVersion?: string | number | null }[];
    timestamp: { provider: string; issuedAt: string; tokenHash: string; detail?: TimestampDescription | null; present: boolean };
  };
  signers: CertificateSigner[];
  ceremonies: CertificateCeremony[];
  constancias: CertificateConstancia[];
  events: CertificateEvent[];
  verification: { url: string | null; code: string | null; manifestVerifyPath: string };
  /** `manifiesto.json` tal como va en el expediente: se adjunta al PDF. */
  manifestJson: string;
  generatedAt: Date;
}

const A4: [number, number] = [595.28, 841.89];
const M = { left: 54, right: 54, top: 60, bottom: 64 };
const CONTENT_W = A4[0] - M.left - M.right;

const C = {
  carbon: rgb(0.098, 0.098, 0.098),
  ink: rgb(0.17, 0.17, 0.17),
  slate: rgb(0.357, 0.404, 0.439),
  faint: rgb(0.6, 0.63, 0.66),
  rule: rgb(0.87, 0.88, 0.89),
  mist: rgb(0.953, 0.953, 0.953),
  green: rgb(0.518, 0.741, 0),
  greenDeep: rgb(0.416, 0.6, 0),
  greenWash: rgb(0.918, 0.953, 0.839),
  amber: rgb(0.71, 0.47, 0.05),
  amberWash: rgb(0.99, 0.95, 0.86),
};

export const METHOD_LABELS: Record<string, string> = {
  DIGITAL: 'Firma digital (PAdES)',
  AUTOGRAFA: 'Firma autógrafa',
  BIOMETRICA: 'Firma biométrica',
  ACCEPT: 'Aceptación expresa',
  PASSKEY: 'Passkey (FIDO2)',
  MULTILATERAL: 'Firma avanzada con certificado propio',
  SSH: 'Llave SSH',
  CERTIFICADO_UNICO: 'Certificado de un solo uso',
  VIDEOFIRMA: 'Videofirma',
};

const CEREMONY_LABELS: Record<string, string> = {
  PASSKEY_DOCUMENT_BOUND: 'Passkey ligada a este documento',
  PASSKEY_SESSION_BOUND: 'Passkey de la sesión de firma',
  SSH_SIGNATURE: 'Firma SSH sobre el hash del documento',
  VIDEO_SIGNATURE: 'Videofirma con frase aleatoria sellada',
  NOM151_CONSTANCIA: 'Constancia de conservación NOM-151',
  ONE_TIME_CERTIFICATE: 'Certificado X.509 emitido solo para esta firma',
  DYNAMIC_SIGNATURE: 'Trazo dinámico cifrado (presión y tiempos)',
  OTP: 'Código de un solo uso verificado',
  ID_SCAN: 'Identificación oficial capturada',
  BIOMETRIC_SIGNATURE: 'Firma biométrica: INE validada y rostro comparado (constancia adjunta)',
};

const EVENT_LABELS: Record<string, string> = {
  DOC_UPLOADED: 'Documento subido',
  DOC_FROZEN: 'Documento congelado (hash fijado)',
  REQUEST_CREATED: 'Solicitud enviada a firma',
  DOCUMENT_VIEWED: 'Documento abierto por el firmante',
  INVITE_RESENT: 'Enlace de firma reenviado',
  CONSENT_ACCEPTED: 'Consentimiento aceptado',
  SIGNATURE_TURN: 'Turno de firma',
  SIGNATURE_STEP_APPLIED: 'Paso de firma cumplido',
  SIGNATURE_APPLIED: 'Firma aplicada',
  SIGNATURE_PENDING: 'Firma en proceso',
  SIGNATURE_FAILED: 'Intento de firma fallido',
  SIGNATURE_REMINDER: 'Recordatorio enviado',
  SIGNATURE_ESCALATED: 'Solicitud escalada',
  SIGNING_SESSION_OPENED: 'Sesión de firma abierta',
  SIGNING_SESSION_PASSKEY_VERIFIED: 'Passkey de la sesión verificada',
  PASSKEY_ASSERTED: 'Passkey verificada',
  OTP_SENT: 'Código enviado',
  OTP_VERIFIED: 'Código verificado',
  ID_CAPTURED: 'Identificación capturada',
  LIVENESS_CAPTURED: 'Prueba de vida capturada',
  BIOMETRIC_CONSENT_ACCEPTED: 'Consentimiento biométrico aceptado',
  ATTACHMENTS_ADDED: 'Anexos agregados',
  DELEGATED: 'Firma delegada',
  REQUEST_REJECTED: 'Solicitud rechazada',
  REQUEST_CANCELLED: 'Solicitud cancelada',
  REQUEST_EXPIRED: 'Solicitud vencida',
  REQUEST_COMPLETED: 'Todas las firmas completas',
  SIGNED_COPY_DOWNLOADED: 'Copia firmada descargada',
  SEALED: 'Expediente sellado',
  EVIDENCE_SEALED: 'Expediente sellado',
};

const CERT_FIELD_LABELS: Record<string, string> = {
  subject: 'Titular',
  issuer: 'Emisor (AC)',
  serialNumber: 'Número de serie',
  notBefore: 'Válido desde',
  notAfter: 'Válido hasta',
  validFrom: 'Válido desde',
  validTo: 'Válido hasta',
  fingerprint256: 'Huella SHA-256',
  rfc: 'RFC',
  curp: 'CURP',
};

const GLOSSARY: [string, string][] = [
  ['Hash SHA-256', 'Huella digital de 256 bits de un archivo. Si cambia un solo bit del documento, la huella es otra; por eso identifica de forma única la versión firmada.'],
  ['Hash original', 'Huella del PDF tal como se congeló al enviarlo a firma. Es la base de toda la cadena de custodia.'],
  ['Hash presentado', 'Huella de la copia que vieron y firmaron las personas (con QR, recuadros y firmas PAdES). Es la que sella la constancia NOM-151.'],
  ['PAdES', 'Firma electrónica avanzada embebida en el PDF (ETSI EN 319 142). Cualquier lector de PDF puede comprobar que el documento no cambió después de firmarse.'],
  ['Sello de tiempo RFC 3161', 'Prueba firmada por una autoridad de sellado (TSA) de que un hash existía en un instante dado. No depende del reloj de Prestige.'],
  ['Constancia NOM-151', 'Constancia de conservación de mensajes de datos (NOM-151-SCFI-2016) emitida por un PSC acreditado ante la Secretaría de Economía. Acredita la integridad del documento desde su emisión.'],
  ['Manifiesto de evidencia', 'Documento JSON firmado con Ed25519 que reúne hashes, firmantes, pruebas y sellos. Va adjunto a este PDF y en el expediente.'],
  ['Cadena de custodia', 'Cada firma encadena el hash del evento anterior: alterar o quitar un evento rompe todos los siguientes.'],
  ['Bitácora encadenada', 'Registro de todo lo que pasó en la solicitud. Cada evento guarda el hash del anterior y la base de datos impide modificarlos.'],
  ['OCSP', 'Consulta en línea a la autoridad certificadora para saber si un certificado estaba vigente o revocado al firmar.'],
  ['Passkey (FIDO2)', 'Credencial criptográfica en el dispositivo del firmante, protegida por huella, rostro o PIN. No se puede robar por correo ni adivinar.'],
  ['Ed25519', 'Algoritmo de firma de curva elíptica con el que Prestige firma el manifiesto.'],
];

const MX_TIME = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Mexico_City',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** «16 de diciembre de 2026 a las 17:56:30», en hora de la Ciudad de México. */
export function mxTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return MX_TIME.format(d);
}

function utc(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace('.000Z', 'Z');
}

function shortHash(h: string | null | undefined, head = 10, tail = 6): string {
  if (!h) return '—';
  return h.length <= head + tail + 1 ? h : `${h.slice(0, head)}…${h.slice(-tail)}`;
}

/** Quita controles y caracteres fuera del plano básico que las fuentes embebidas no tienen. */
function clean(s: unknown): string {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[\u2028\u2029]/g, ' ');
}

interface Fonts {
  regular: PDFFont;
  medium: PDFFont;
  bold: PDFFont;
  mono: PDFFont;
  monoMedium: PDFFont;
}

function assetsDir(): string {
  // src/evidence → ../../assets (en desarrollo) y dist/src/evidence → ../../../assets (compilado).
  for (const candidate of [join(__dirname, '..', '..', 'assets'), join(__dirname, '..', '..', '..', 'assets'), join(process.cwd(), 'assets')]) {
    try {
      readFileSync(join(candidate, 'fonts', 'DMSans_400Regular.ttf'));
      return candidate;
    } catch {
      // siguiente
    }
  }
  throw new Error('No se encontraron las fuentes del certificado de evidencia (assets/fonts)');
}

let cachedAssets: { fonts: Record<keyof Fonts, Buffer>; mark: Buffer } | null = null;
function loadAssets() {
  if (cachedAssets) return cachedAssets;
  const dir = assetsDir();
  const f = (name: string) => readFileSync(join(dir, 'fonts', name));
  cachedAssets = {
    fonts: {
      regular: f('DMSans_400Regular.ttf'),
      medium: f('DMSans_500Medium.ttf'),
      bold: f('DMSans_700Bold.ttf'),
      mono: f('DMMono_400Regular.ttf'),
      monoMedium: f('DMMono_500Medium.ttf'),
    },
    mark: readFileSync(join(dir, 'brand', 'seguridata-logo.png')),
  };
  return cachedAssets;
}

/** Cursor de maquetación: escribe hacia abajo y abre página nueva cuando no cabe. */
class Layout {
  page!: PDFPage;
  y = 0;
  readonly pages: PDFPage[] = [];

  constructor(
    readonly pdf: PDFDocument,
    readonly fonts: Fonts,
    readonly mark: PDFImage,
  ) {}

  newPage(): void {
    this.page = this.pdf.addPage(A4);
    this.pages.push(this.page);
    this.y = A4[1] - M.top;
    if (this.pages.length > 1) this.runningHeader();
  }

  private runningHeader(): void {
    const top = A4[1] - 34;
    this.page.drawImage(this.mark, { x: M.left, y: top - 4, width: 12, height: 12 });
    this.page.drawText('SeguriData', { x: M.left + 16, y: top - 1, size: 8.5, font: this.fonts.bold, color: C.carbon });
    const w = this.fonts.bold.widthOfTextAtSize('SeguriData', 8.5);
    this.page.drawText('Prestige', { x: M.left + 19 + w, y: top - 1, size: 8.5, font: this.fonts.regular, color: C.slate });
    const label = 'CERTIFICADO DE EVIDENCIA';
    this.spaced(label, A4[0] - M.right, top - 1, 6.5, this.fonts.medium, C.greenDeep, 1.2, 'right');
    this.page.drawLine({ start: { x: M.left, y: top - 10 }, end: { x: A4[0] - M.right, y: top - 10 }, thickness: 0.5, color: C.rule });
  }

  ensure(h: number): void {
    if (this.y - h < M.bottom) this.newPage();
  }

  /** Texto con espaciado entre letras (etiquetas en mayúsculas). */
  spaced(text: string, x: number, y: number, size: number, font: PDFFont, color: RGB, tracking: number, align: 'left' | 'right' = 'left'): number {
    const chars = [...clean(text)];
    const width = chars.reduce((acc, ch) => acc + font.widthOfTextAtSize(ch, size) + tracking, -tracking);
    let cx = align === 'right' ? x - width : x;
    for (const ch of chars) {
      this.page.drawText(ch, { x: cx, y, size, font, color });
      cx += font.widthOfTextAtSize(ch, size) + tracking;
    }
    return width;
  }

  /** Parte un texto en líneas que caben en `width`; las cadenas largas sin espacios (hashes) se cortan por carácter. */
  wrap(text: string, font: PDFFont, size: number, width: number): string[] {
    const lines: string[] = [];
    for (const para of clean(text).split('\n')) {
      let line = '';
      for (const word of para.split(/(\s+)/)) {
        if (!word) continue;
        const candidate = line + word;
        if (font.widthOfTextAtSize(candidate, size) <= width) {
          line = candidate;
          continue;
        }
        if (line.trim()) lines.push(line.trimEnd());
        line = word.trimStart();
        while (font.widthOfTextAtSize(line, size) > width) {
          let cut = line.length - 1;
          while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut--;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      }
      lines.push(line.trimEnd());
    }
    return lines;
  }

  paragraph(text: string, opts: { font?: PDFFont; size?: number; color?: RGB; x?: number; width?: number; leading?: number; after?: number } = {}): void {
    const font = opts.font ?? this.fonts.regular;
    const size = opts.size ?? 9.5;
    const leading = opts.leading ?? size * 1.45;
    const x = opts.x ?? M.left;
    const lines = this.wrap(text, font, size, opts.width ?? CONTENT_W - (x - M.left));
    for (const line of lines) {
      this.ensure(leading);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: opts.color ?? C.ink });
      this.y -= leading;
    }
    this.y -= opts.after ?? 0;
  }

  section(num: string, title: string, intro?: string): void {
    this.ensure(70);
    this.y -= 8;
    this.spaced(num, M.left, this.y - 8, 7, this.fonts.medium, C.greenDeep, 1.4);
    this.y -= 14;
    this.page.drawText(clean(title), { x: M.left, y: this.y - 17, size: 17, font: this.fonts.bold, color: C.carbon });
    this.y -= 26;
    if (intro) this.paragraph(intro, { size: 9, color: C.slate, after: 4 });
    this.y -= 6;
  }

  subheading(text: string, note?: string): void {
    this.ensure(40);
    this.y -= 6;
    this.page.drawText(clean(text), { x: M.left, y: this.y - 11, size: 11, font: this.fonts.bold, color: C.carbon });
    if (note) {
      const w = this.fonts.bold.widthOfTextAtSize(clean(text), 11);
      this.page.drawText(clean(note), { x: M.left + w + 8, y: this.y - 11, size: 8.5, font: this.fonts.regular, color: C.slate });
    }
    this.y -= 20;
  }

  /** Fila etiqueta / valor con regla fina debajo (estilo editorial). */
  row(label: string, value: string, opts: { mono?: boolean; x?: number; width?: number; labelWidth?: number; valueColor?: RGB } = {}): void {
    const x = opts.x ?? M.left;
    const width = opts.width ?? CONTENT_W - (x - M.left);
    const labelW = opts.labelWidth ?? 132;
    const font = opts.mono ? this.fonts.mono : this.fonts.regular;
    const size = opts.mono ? 8 : 9;
    const leading = opts.mono ? 11.5 : 12.5;
    const lines = this.wrap(value || '—', font, size, width - labelW - 4);
    const labelLines = this.wrap(label, this.fonts.medium, 8, labelW - 10);
    const h = Math.max(lines.length * leading, labelLines.length * 11) + 9;
    this.ensure(h);
    labelLines.forEach((l, i) => this.page.drawText(l, { x, y: this.y - 10 - i * 11, size: 8, font: this.fonts.medium, color: C.slate }));
    lines.forEach((l, i) => this.page.drawText(l, { x: x + labelW, y: this.y - 10 - i * leading, size, font, color: opts.valueColor ?? C.ink }));
    this.y -= h;
    this.page.drawLine({ start: { x, y: this.y + 3 }, end: { x: x + width, y: this.y + 3 }, thickness: 0.4, color: C.rule });
  }

  gap(h: number): void {
    this.y -= h;
  }
}

/** Dibuja una palomita dentro de un círculo (sin depender de glifos de la fuente). */
function checkBadge(page: PDFPage, cx: number, cy: number, r: number, color: RGB): void {
  page.drawCircle({ x: cx, y: cy, size: r, color });
  page.drawLine({ start: { x: cx - r * 0.45, y: cy + r * 0.02 }, end: { x: cx - r * 0.1, y: cy - r * 0.35 }, thickness: r * 0.22, color: rgb(1, 1, 1) });
  page.drawLine({ start: { x: cx - r * 0.1, y: cy - r * 0.35 }, end: { x: cx + r * 0.5, y: cy + r * 0.38 }, thickness: r * 0.22, color: rgb(1, 1, 1) });
}

function pendingBadge(page: PDFPage, cx: number, cy: number, r: number, color: RGB): void {
  page.drawCircle({ x: cx, y: cy, size: r, color });
  page.drawLine({ start: { x: cx, y: cy + r * 0.45 }, end: { x: cx, y: cy - r * 0.05 }, thickness: r * 0.22, color: rgb(1, 1, 1) });
  page.drawCircle({ x: cx, y: cy - r * 0.38, size: r * 0.12, color: rgb(1, 1, 1) });
}

function signerName(s: { name?: string | null; email?: string | null; signerId: string }): string {
  return clean(s.name?.trim() || s.email?.trim() || s.signerId);
}

function certificateRows(cert: Record<string, unknown> | undefined): [string, string][] {
  if (!cert) return [];
  const rows: [string, string][] = [];
  for (const [k, v] of Object.entries(cert)) {
    if (v === null || v === undefined || typeof v === 'object') continue;
    if (/pem|der|p12|key|passphrase/i.test(k)) continue;
    const label = CERT_FIELD_LABELS[k];
    if (!label) continue;
    rows.push([label, String(v).replace(/\n/g, ', ')]);
  }
  return rows;
}

function ceremonySummary(c: CertificateCeremony): string {
  const d = c.data ?? {};
  const bits: string[] = [];
  if (c.kind === 'ID_SCAN') bits.push(d.validated ? 'validada' : 'sin validar contra el padrón');
  if (c.kind === 'BIOMETRIC_SIGNATURE') {
    const ine = (d.ine ?? {}) as { checks?: { name?: unknown; result?: unknown }[]; validationId?: unknown };
    const checks = Array.isArray(ine.checks) ? ine.checks : [];
    if (typeof ine.validationId === 'string') bits.push(`Verificamex ${ine.validationId}`);
    if (checks.length) bits.push(`${checks.filter((k) => /^(ok|true|válid|valid|aprob)/i.test(String(k.result ?? ''))).length}/${checks.length} revisiones correctas`);
    bits.push(d.liveness ? 'con prueba de vida (Veriff)' : 'sin prueba de vida');
    if (typeof d.bindingHash === 'string') bits.push(`vínculo ${shortHash(d.bindingHash, 8, 4)}`);
  }
  if (typeof d.channel === 'string') bits.push(`canal ${String(d.channel).toLowerCase()}`);
  if (typeof d.fingerprint === 'string') bits.push(`huella ${String(d.fingerprint)}`);
  if (typeof d.phrase === 'string') bits.push(`frase «${String(d.phrase)}»`);
  if (typeof d.serialNumber === 'string') bits.push(`serie ${String(d.serialNumber)}`);
  if (typeof d.credentialId === 'string') bits.push(`credencial ${shortHash(String(d.credentialId), 8, 4)}`);
  if (typeof d.userVerified === 'boolean') bits.push(d.userVerified ? 'con verificación del usuario' : 'sin verificación del usuario');
  return bits.join(' · ');
}

export async function renderEvidenceCertificate(input: EvidenceCertificateInput): Promise<Buffer> {
  const assets = loadAssets();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fonts: Fonts = {
    regular: await pdf.embedFont(assets.fonts.regular, { subset: true }),
    medium: await pdf.embedFont(assets.fonts.medium, { subset: true }),
    bold: await pdf.embedFont(assets.fonts.bold, { subset: true }),
    mono: await pdf.embedFont(assets.fonts.mono, { subset: true }),
    monoMedium: await pdf.embedFont(assets.fonts.monoMedium, { subset: true }),
  };
  const mark = await pdf.embedPng(assets.mark);
  const m = input.manifest;
  const L = new Layout(pdf, fonts, mark);

  pdf.setTitle(`Certificado de evidencia · ${clean(input.document.filename)}`);
  pdf.setSubject(`${input.request.folio ? `Folio ${input.request.folio} · ` : ''}Manifiesto ${m.manifestId} · solicitud ${m.signatureRequestId}`);
  pdf.setAuthor('Prestige · SeguriData Privada S.A. de C.V.');
  pdf.setCreator('Prestige');
  pdf.setProducer('Prestige · certificado de evidencia');
  pdf.setKeywords(['evidencia', 'NOM-151', 'RFC 3161', 'PAdES', m.manifestId, m.originalHash]);
  pdf.setCreationDate(input.generatedAt);
  pdf.setModificationDate(input.generatedAt);
  await pdf.attach(Buffer.from(input.manifestJson, 'utf8'), 'manifiesto.json', {
    mimeType: 'application/json',
    description: 'Manifiesto de evidencia firmado (Ed25519). Verifícalo con el verificador del expediente.',
    creationDate: input.generatedAt,
    modificationDate: input.generatedAt,
  });

  // ─── Portada ───────────────────────────────────────────────────────────────
  L.newPage();
  const page = L.page;
  page.drawRectangle({ x: 0, y: A4[1] - 6, width: A4[0], height: 6, color: C.green });
  page.drawImage(mark, { x: M.left, y: A4[1] - 74, width: 26, height: 26 });
  page.drawText('SeguriData', { x: M.left + 34, y: A4[1] - 60, size: 15, font: fonts.bold, color: C.carbon });
  page.drawText('Prestige · Evidencia criptográfica', { x: M.left + 34, y: A4[1] - 73, size: 8.5, font: fonts.regular, color: C.slate });
  L.spaced('CERTIFICADO DE EVIDENCIA', A4[0] - M.right, A4[1] - 58, 7.5, fonts.medium, C.greenDeep, 1.6, 'right');
  const emitted = [input.request.folio ? `Folio ${input.request.folio}` : null, `Emitido ${mxTime(input.generatedAt.toISOString())}`]
    .filter(Boolean)
    .join(' · ');
  page.drawText(emitted, { x: A4[0] - M.right - fonts.regular.widthOfTextAtSize(emitted, 7.5), y: A4[1] - 72, size: 7.5, font: fonts.regular, color: C.slate });

  L.y = A4[1] - 118;
  L.spaced('DOCUMENTO FIRMADO', M.left, L.y, 7, fonts.medium, C.slate, 1.4);
  L.y -= 10;
  const qrSize = 118;
  const titleWidth = CONTENT_W - qrSize - 24;
  for (const line of L.wrap(input.document.filename, fonts.bold, 22, titleWidth).slice(0, 3)) {
    page.drawText(line, { x: M.left, y: L.y - 22, size: 22, font: fonts.bold, color: C.carbon });
    L.y -= 28;
  }
  const subtitle = [input.document.caseTitle ? `Expediente «${clean(input.document.caseTitle)}»` : null, clean(input.tenantName)].filter(Boolean).join(' · ');
  L.paragraph(subtitle, { size: 9.5, color: C.slate, width: titleWidth });

  // QR al verificador.
  const qrTarget = input.verification.url ?? input.verification.manifestVerifyPath;
  const qrPng = await QRCode.toBuffer(qrTarget, { type: 'png', errorCorrectionLevel: 'M', margin: 0, width: 360, color: { dark: '#191919', light: '#ffffff' } });
  const qr = await pdf.embedPng(qrPng);
  const qrX = A4[0] - M.right - qrSize;
  const qrY = A4[1] - 118 - qrSize - 4;
  page.drawImage(qr, { x: qrX, y: qrY, width: qrSize, height: qrSize });
  const qrLabel = 'Escanea para verificar';
  page.drawText(qrLabel, { x: qrX + (qrSize - fonts.medium.widthOfTextAtSize(qrLabel, 7.5)) / 2, y: qrY - 12, size: 7.5, font: fonts.medium, color: C.carbon });
  if (input.verification.code) {
    const code = input.verification.code;
    const cs = Math.min(7, (qrSize / Math.max(fonts.mono.widthOfTextAtSize(code, 7), 1)) * 7);
    page.drawText(code, { x: qrX + (qrSize - fonts.mono.widthOfTextAtSize(code, cs)) / 2, y: qrY - 22, size: cs, font: fonts.mono, color: C.slate });
  }

  // Veredicto.
  L.y = Math.min(L.y - 10, qrY - 40);
  const allSigned = input.signers.length > 0;
  const sealed = m.timestamp.present;
  const boxH = 64;
  page.drawRectangle({ x: M.left, y: L.y - boxH, width: CONTENT_W, height: boxH, color: sealed ? C.greenWash : C.amberWash });
  page.drawRectangle({ x: M.left, y: L.y - boxH, width: 3, height: boxH, color: sealed ? C.green : C.amber });
  if (allSigned) checkBadge(page, M.left + 26, L.y - 22, 10, C.greenDeep);
  else pendingBadge(page, M.left + 26, L.y - 22, 10, C.amber);
  const verdict = `Firmado por ${input.signers.length} ${input.signers.length === 1 ? 'persona' : 'personas'} · expediente sellado`;
  page.drawText(verdict, { x: M.left + 46, y: L.y - 26, size: 12.5, font: fonts.bold, color: C.carbon });
  const tsLine = sealed
    ? `Sello de tiempo RFC 3161 de ${clean(m.timestamp.detail?.tsa ?? m.timestamp.provider)} · ${mxTime(m.timestamp.issuedAt)}`
    : 'Sin sello de tiempo de tercero: el servicio de sellado no estaba configurado al cerrar. La integridad se prueba con el manifiesto firmado y las cadenas de hashes.';
  const tsLines = L.wrap(tsLine, fonts.regular, 8.5, CONTENT_W - 60);
  tsLines.slice(0, 2).forEach((line, i) => page.drawText(line, { x: M.left + 46, y: L.y - 41 - i * 11, size: 8.5, font: fonts.regular, color: C.ink }));
  L.y -= boxH + 22;

  // Datos clave en dos columnas.
  const colW = (CONTENT_W - 24) / 2;
  const startY = L.y;
  const leftRows: [string, string][] = [
    ...(input.request.folio ? ([['Folio', input.request.folio]] as [string, string][]) : []),
    ['Enviado por', clean(input.request.requestedByName) || '—'],
    ['Enviado el', mxTime(input.request.createdAt)],
    ['Orden de firma', m.signingOrder === 'PARALELO' ? 'En paralelo' : 'Secuencial'],
  ];
  const rightRows: [string, string][] = [
    ['Manifiesto', m.manifestId],
    ['Sellado el', mxTime(m.createdAt)],
    ['Versión del documento', String(m.documentVersion)],
  ];
  for (const [label, value] of leftRows) L.row(label, value, { width: colW, labelWidth: 96 });
  const leftEnd = L.y;
  L.y = startY;
  for (const [label, value] of rightRows) L.row(label, value, { x: M.left + colW + 24, width: colW, labelWidth: 96 });
  L.y = Math.min(leftEnd, L.y) - 18;

  // Huella del documento.
  L.spaced('HUELLA DEL DOCUMENTO (SHA-256)', M.left, L.y - 7, 7, fonts.medium, C.slate, 1.4);
  L.y -= 18;
  L.row('Original congelado', m.originalHash, { mono: true, labelWidth: 112 });
  L.row('Copia firmada', m.presentedHash, { mono: true, labelWidth: 112 });
  L.gap(18);

  // Firmantes.
  L.spaced('FIRMANTES', M.left, L.y - 7, 7, fonts.medium, C.slate, 1.4);
  L.y -= 16;
  for (const s of input.signers) {
    L.ensure(34);
    checkBadge(L.page, M.left + 7, L.y - 11, 6, C.green);
    L.page.drawText(signerName(s), { x: M.left + 20, y: L.y - 14, size: 10, font: fonts.bold, color: C.carbon });
    const method = METHOD_LABELS[s.method ?? ''] ?? clean(s.method ?? '—');
    L.page.drawText(clean(s.email ?? ''), { x: M.left + 20, y: L.y - 26, size: 8, font: fonts.regular, color: C.slate });
    const right = mxTime(s.signedAt);
    L.page.drawText(method, { x: M.left + CONTENT_W * 0.5, y: L.y - 14, size: 8.5, font: fonts.medium, color: C.ink });
    L.page.drawText(right, { x: M.left + CONTENT_W * 0.5, y: L.y - 26, size: 8, font: fonts.regular, color: C.slate });
    L.y -= 34;
    L.page.drawLine({ start: { x: M.left, y: L.y + 4 }, end: { x: M.left + CONTENT_W, y: L.y + 4 }, thickness: 0.4, color: C.rule });
  }

  L.gap(12);
  L.paragraph('Las horas están en tiempo de la Ciudad de México; en el detalle técnico se dan también en UTC.', { size: 8.5, color: C.slate, after: 4 });
  L.paragraph(
    'Este certificado es la versión legible del expediente. La prueba es criptográfica: el manifiesto firmado va adjunto a este PDF y en el expediente descargable, y cualquiera puede comprobarlo en línea con el QR o sin conexión con el verificador incluido.',
    { size: 8.5, color: C.slate },
  );

  // ─── 1. Datos generales ────────────────────────────────────────────────────
  L.newPage();
  L.section('01', 'Datos generales del documento');
  L.row('Documento', input.document.filename);
  if (input.document.caseTitle) L.row('Expediente', input.document.caseTitle);
  L.row('Empresa', input.tenantName);
  if (input.request.folio) L.row('Folio de la solicitud', input.request.folio, { mono: true });
  L.row('ID del documento', m.documentId, { mono: true });
  L.row('ID de la solicitud', m.signatureRequestId, { mono: true });
  L.row('ID del manifiesto', m.manifestId, { mono: true });
  if (input.verification.code) L.row('Código de verificación', input.verification.code, { mono: true });
  if (input.verification.url) L.row('Verificación en línea', input.verification.url, { mono: true });
  L.row('Hash original (SHA-256)', m.originalHash, { mono: true });
  L.row('Hash de la copia firmada', m.presentedHash, { mono: true });

  // ─── 2. Constancia NOM-151 ─────────────────────────────────────────────────
  L.section(
    '02',
    'Constancia de conservación NOM-151',
    'Emitida por un Prestador de Servicios de Certificación acreditado ante la Secretaría de Economía sobre el hash de la copia firmada. Acredita que el documento existía así en esa fecha y que no ha cambiado desde entonces.',
  );
  if (!input.constancias.length) {
    L.paragraph('Este expediente no tiene constancia NOM-151: el servicio de conservación no estaba configurado al cerrar la solicitud.', { size: 9, color: C.amber });
  }
  for (const c of input.constancias) {
    const d = c.detail;
    L.row('Emisor', d?.tsa ?? '—');
    L.row('AC del emisor', d?.tsaIssuer ?? '—');
    L.row('Número de constancia', d?.serialNumber ?? '—', { mono: true });
    L.row('Fecha de expedición', d ? `${utc(d.genTime)} · ${mxTime(d.genTime)}` : '—');
    L.row('Política', d?.policy ?? '—', { mono: true });
    L.row('Algoritmo', d?.hashAlgorithm ?? 'SHA-256');
    L.row('Hash conservado', c.sealedSha256, { mono: true });
    L.row('Objeto conservado', c.sealedObject ?? 'Copia firmada del documento');
    L.row('Firma de la constancia', c.signatureVerified === false ? 'No verificada' : 'Verificada (CMS sobre la constancia)', {
      valueColor: c.signatureVerified === false ? C.amber : C.greenDeep,
    });
    L.row('Archivo en el expediente', c.fileName, { mono: true });
    L.gap(10);
  }

  // ─── 3. Evidencia por firmante ─────────────────────────────────────────────
  L.section('03', 'Evidencia criptográfica por firmante', 'Cada firma queda ligada al hash del documento, con su método, las verificaciones de identidad que se cumplieron y su sello de tiempo propio.');
  input.signers.forEach((s, idx) => {
    L.subheading(`${idx + 1}. ${signerName(s)}`, s.email && s.name ? clean(s.email) : undefined);
    L.row('Tipo de firma', METHOD_LABELS[s.method ?? ''] ?? clean(s.method ?? '—'));
    L.row('Fecha de firma', `${utc(s.signedAt)} · ${mxTime(s.signedAt)}`);
    L.row('Algoritmo', s.algorithm ?? 'SHA-256');
    if (s.provider) L.row('Proveedor de firma', s.provider);
    L.row('Hash de la firma', s.signatureHash, { mono: true });
    for (const [label, value] of certificateRows(s.certificate)) L.row(`Certificado · ${label}`, value, { mono: label === 'Número de serie' || label === 'Huella SHA-256' });
    const rev = s.revocation;
    if (rev?.method === 'OCSP') {
      const statusText = rev.status === 'good' ? 'Vigente (no revocado)' : rev.status === 'revoked' ? `REVOCADO${rev.revokedAt ? ` desde ${mxTime(rev.revokedAt)}` : ''}` : 'Desconocido para la AC';
      L.row('OCSP · estado al firmar', statusText, { valueColor: rev.status === 'good' ? C.greenDeep : C.amber });
      L.row('OCSP · respondedor', `${clean(rev.responder)}${rev.responderSerial ? ` · serie ${rev.responderSerial}` : ''}`);
      L.row('OCSP · consulta', `${utc(rev.producedAt)} · ${rev.url}`);
      L.row('OCSP · firma de la respuesta', rev.signatureVerified ? 'Verificada y autorizada por la AC del certificado' : 'No verificada', {
        valueColor: rev.signatureVerified ? C.greenDeep : C.amber,
      });
      L.row('OCSP · SHA-256 de la respuesta', rev.sha256, { mono: true });
    } else if (rev?.method === 'NONE') {
      L.row('Revocación', rev.reason, { valueColor: C.slate });
    }
    if (s.eventTimestamp) {
      const d = s.eventTimestamp.detail;
      L.row('Sello de tiempo', `${clean(d?.tsa ?? s.eventTimestamp.provider)} · ${mxTime(s.eventTimestamp.issuedAt)}`);
      if (d?.tsaIssuer) L.row('AC de la TSA', d.tsaIssuer);
      if (d) L.row('Serie del sello', d.serialNumber, { mono: true });
      L.row('Hash del sello', s.eventTimestamp.tokenHash, { mono: true });
    } else {
      L.row('Sello de tiempo', 'Sin sello propio (servicio de sellado no configurado al firmar)', { valueColor: C.amber });
    }
    const consent = m.consentRecords.filter((c) => c.signerId === s.signerId);
    for (const c of consent) {
      L.row('Consentimiento', `Aceptado ${mxTime(c.acceptedAt)}${c.textVersion ? ` · texto v${c.textVersion}` : ''}${c.ipHash ? ` · IP (hash) ${shortHash(c.ipHash)}` : ''}`);
    }
    const proofs = input.ceremonies.filter((c) => c.signerId === s.signerId && c.kind !== 'NOM151_CONSTANCIA');
    for (const p of proofs) {
      const summary = ceremonySummary(p);
      L.row(CEREMONY_LABELS[p.kind] ?? p.kind, `${mxTime(p.at)}${summary ? ` · ${summary}` : ''}${p.sha256 ? `\nSHA-256 ${p.sha256}` : ''}`);
    }
    L.gap(12);
  });

  // ─── 4. Integridad del expediente ──────────────────────────────────────────
  L.section('04', 'Integridad del expediente', 'Hashes que amarran todo lo anterior. Si cualquier dato cambia, el verificador lo detecta.');
  L.row('signedHash', m.signedHash, { mono: true });
  L.row('packageHash', m.packageHash, { mono: true });
  if (m.manifestHash) L.row('Hash del manifiesto', m.manifestHash, { mono: true });
  L.row('Firma del manifiesto', m.manifestSigned ? `Ed25519 · llave ${m.manifestSigningKeyId ?? '—'}` : 'Sin firmar (falta la llave del servidor)', {
    valueColor: m.manifestSigned ? C.ink : C.amber,
  });
  if (m.timestamp.present) {
    const d = m.timestamp.detail;
    L.row('Sello del paquete', `${clean(d?.tsa ?? m.timestamp.provider)} · ${utc(m.timestamp.issuedAt)}`);
    if (d) L.row('Serie del sello', d.serialNumber, { mono: true });
    L.row('Hash del token', m.timestamp.tokenHash, { mono: true });
  }
  L.subheading('Cadena de custodia', `${m.chainOfCustody.length} eslabones`);
  m.chainOfCustody.forEach((e, i) => {
    const who = input.signers.find((s) => s.signerId === e.actorId);
    L.row(`#${i + 1} ${who ? signerName(who) : e.actorId}`, `${utc(e.at)}\n${e.hashAfter}`, { mono: true });
  });

  // ─── 5. Bitácora ───────────────────────────────────────────────────────────
  L.section('05', 'Bitácora de eventos', 'Todo lo que pasó en la solicitud, en orden. Cada evento guarda el hash del anterior; la base de datos rechaza cualquier modificación.');
  for (const e of input.events) {
    const label = EVENT_LABELS[e.action] ?? clean(e.action.toLowerCase().replace(/_/g, ' '));
    const who = clean(e.actorName?.trim() || e.actorId);
    const when = mxTime(e.at);
    const lines = L.wrap(`${label} · ${who}`, fonts.medium, 8.5, CONTENT_W - 150);
    const h = Math.max(lines.length * 11, 11) + (e.hash ? 11 : 0) + 8;
    L.ensure(h);
    L.page.drawCircle({ x: M.left + 3, y: L.y - 7, size: 2.2, color: C.green });
    L.page.drawText(when, { x: M.left + 12, y: L.y - 10, size: 7.5, font: fonts.regular, color: C.slate });
    lines.forEach((line, i) => L.page.drawText(line, { x: M.left + 150, y: L.y - 10 - i * 11, size: 8.5, font: fonts.medium, color: C.ink }));
    if (e.hash) L.page.drawText(`hash ${e.hash}`, { x: M.left + 150, y: L.y - 10 - lines.length * 11, size: 6.5, font: fonts.mono, color: C.faint });
    L.y -= h;
  }
  if (!input.events.length) L.paragraph('Sin eventos registrados.', { size: 9, color: C.slate });

  // ─── 6. Cómo verificar ─────────────────────────────────────────────────────
  L.section('06', 'Cómo verificar este expediente');
  L.paragraph('En línea, sin cuenta', { font: fonts.bold, size: 10, after: 2 });
  L.paragraph(
    input.verification.url
      ? `Escanea el QR de la portada o abre ${input.verification.url}. El verificador recalcula todos los hashes, la firma del manifiesto, los sellos de tiempo y las pruebas de cada firmante.`
      : `Consulta ${input.verification.manifestVerifyPath}: recalcula todos los hashes, la firma del manifiesto, los sellos y las pruebas de cada firmante.`,
    { size: 9, after: 8 },
  );
  L.paragraph('Sin conexión, sin depender de nadie', { font: fonts.bold, size: 10, after: 2 });
  L.paragraph(
    'Descarga el expediente (ZIP). Incluye el documento, el manifiesto firmado, la llave pública, los sellos, las constancias, la bitácora encadenada y un verificador. Con Node.js: «cd verificador && npm install && node verify.mjs ..». La lista pack.sha256 se comprueba con «sha256sum -c pack.sha256».',
    { size: 9, after: 8 },
  );
  L.paragraph('Con herramientas estándar', { font: fonts.bold, size: 10, after: 2 });
  L.paragraph(
    'La firma PAdES del PDF se ve en cualquier lector de PDF. Las constancias NOM-151 y los sellos se leen con «openssl ts -reply -in constancia.tsr -text» y se validan contra la cadena del PSC.',
    { size: 9 },
  );

  // ─── 7. Glosario ───────────────────────────────────────────────────────────
  L.section('07', 'Glosario');
  for (const [term, def] of GLOSSARY) {
    const lines = L.wrap(def, fonts.regular, 8.5, CONTENT_W - 132);
    L.ensure(lines.length * 12 + 10);
    L.page.drawText(term, { x: M.left, y: L.y - 10, size: 8.5, font: fonts.bold, color: C.carbon });
    lines.forEach((line, i) => L.page.drawText(line, { x: M.left + 132, y: L.y - 10 - i * 12, size: 8.5, font: fonts.regular, color: C.ink }));
    L.y -= lines.length * 12 + 10;
  }

  // ─── Pie en todas las páginas ──────────────────────────────────────────────
  const total = L.pages.length;
  L.pages.forEach((p, i) => {
    p.drawLine({ start: { x: M.left, y: 44 }, end: { x: A4[0] - M.right, y: 44 }, thickness: 0.4, color: C.rule });
    const left = `Manifiesto ${m.manifestId}${m.manifestHash ? ` · hash ${shortHash(m.manifestHash, 12, 8)}` : ''}`;
    p.drawText(left, { x: M.left, y: 32, size: 6.5, font: fonts.mono, color: C.faint });
    const right = `${i + 1} / ${total}`;
    p.drawText(right, { x: A4[0] - M.right - fonts.medium.widthOfTextAtSize(right, 7.5), y: 32, size: 7.5, font: fonts.medium, color: C.slate });
  });

  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
