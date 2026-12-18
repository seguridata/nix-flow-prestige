import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';

/**
 * Constancia de la firma biométrica en PDF (una por firmante): datos de la firma, lectura de la INE, cada revisión del
 * proveedor (comparación facial, Lista Nominal, RENAPO…), la prueba de vida, la regla de vinculación con su hash, las
 * fotos de la INE y la selfie, y al final el certificado que emitió el proveedor tal cual (sus páginas copiadas).
 * Va cifrada en storage y dentro del expediente (`biometria/`).
 */
export interface BiometricEvidenceInput {
  signerName: string;
  signerId: string;
  documentTitle?: string | null;
  documentHash: string;
  signatureRequestId: string;
  signedAt: Date;
  bindingRule: string;
  bindingHash: string;
  ine: {
    provider: string;
    validationId: string;
    decidedAt: Date | null;
    resultSha256: string | null;
    certificateSha256: string | null;
    /** Datos leídos de la INE (nombre, CURP, clave de elector…), ya legibles. */
    ocr: { label: string; value: string }[];
    checks: { name: string; result: string }[];
  };
  liveness: { provider: string; sessionId: string; decidedAt: Date | null; resultSha256: string | null; decision: string } | null;
  timestamp?: { provider: string; issuedAt: string; tokenHash: string } | null;
  images: { label: string; bytes: Buffer; mime: string }[];
  providerCertificate: Buffer | null;
}

const GREEN = rgb(0x84 / 255, 0xbd / 255, 0);
const CARBON = rgb(0x19 / 255, 0x19 / 255, 0x19 / 255);
const SLATE = rgb(0x5b / 255, 0x67 / 255, 0x70 / 255);
const MIST = rgb(0xf3 / 255, 0xf3 / 255, 0xf3 / 255);
const A4: [number, number] = [595.28, 841.89];
const MARGIN = 48;

/** Helvetica estándar solo dibuja WinAnsi: lo demás se cambia por «?» en vez de reventar. */
function safe(text: string): string {
  return text.replace(/[^\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026]/g, '?');
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of safe(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      // Palabras sin espacios (hashes) se parten por caracteres.
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width) {
        let cut = w.length;
        while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
        if (line) {
          out.push(line);
          line = '';
        }
        out.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) > width) {
        out.push(line);
        line = w;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

const fmt = (d: Date | null | undefined) =>
  d ? `${d.toISOString().replace('T', ' ').slice(0, 19)} UTC` : 'sin fecha';

export async function buildBiometricEvidencePdf(input: BiometricEvidenceInput): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Constancia de firma biométrica');
  pdf.setSubject(`Solicitud ${input.signatureRequestId}`);
  pdf.setProducer('Prestige');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);

  let page: PDFPage = pdf.addPage(A4);
  let y = A4[1] - MARGIN;
  const width = A4[0] - MARGIN * 2;

  const header = (p: PDFPage) => {
    p.drawRectangle({ x: 0, y: A4[1] - 6, width: A4[0], height: 6, color: GREEN });
    p.drawText('PRESTIGE  ·  SEGURIDATA', { x: MARGIN, y: A4[1] - 30, size: 8, font: bold, color: SLATE });
  };
  header(page);
  y -= 20;
  const ensure = (h: number) => {
    if (y - h < MARGIN) {
      page = pdf.addPage(A4);
      header(page);
      y = A4[1] - MARGIN - 20;
    }
  };
  const title = (text: string) => {
    ensure(40);
    y -= 10;
    page.drawRectangle({ x: MARGIN, y: y - 3, width: 3, height: 16, color: GREEN });
    page.drawText(safe(text), { x: MARGIN + 10, y, size: 13, font: bold, color: CARBON });
    y -= 18;
  };
  const row = (label: string, value: string, opts: { mono?: boolean } = {}) => {
    const f = opts.mono ? mono : font;
    const size = opts.mono ? 8.5 : 9.5;
    const labelW = 150;
    const lines = wrap(value || '—', f, size, width - labelW);
    ensure(lines.length * 12 + 6);
    page.drawText(safe(label), { x: MARGIN, y, size: 9, font: bold, color: SLATE });
    for (const [i, l] of lines.entries()) page.drawText(l, { x: MARGIN + labelW, y: y - i * 12, size, font: f, color: CARBON });
    y -= lines.length * 12 + 3;
  };
  const para = (text: string) => {
    const lines = wrap(text, font, 9, width);
    ensure(lines.length * 12 + 4);
    for (const l of lines) {
      page.drawText(l, { x: MARGIN, y, size: 9, font, color: SLATE });
      y -= 12;
    }
    y -= 4;
  };

  // Portada
  page.drawText('Constancia de firma biométrica', { x: MARGIN, y, size: 22, font: bold, color: CARBON });
  y -= 22;
  para(
    'El firmante firmó con su biometría: su INE fue validada por el proveedor (lectura, comparación facial contra una ' +
      'selfie, Lista Nominal y RENAPO)' +
      (input.liveness ? ' y confirmó con una prueba de vida que era una persona presente' : '') +
      '. La firma une el hash del documento congelado con el hash de cada resultado del proveedor.',
  );

  title('Datos generales');
  row('Firmante', input.signerName);
  row('Identificador', input.signerId);
  if (input.documentTitle) row('Documento', input.documentTitle);
  row('Solicitud', input.signatureRequestId, { mono: true });
  row('Hash del documento', input.documentHash.toUpperCase(), { mono: true });
  row('Fecha de firma', fmt(input.signedAt));

  title('Validación de la INE');
  row('Proveedor', input.ine.provider);
  row('Folio de validación', input.ine.validationId, { mono: true });
  row('Resultado', 'Aprobada');
  row('Fecha', fmt(input.ine.decidedAt));
  for (const f of input.ine.ocr) row(f.label, f.value);
  if (input.ine.resultSha256) row('Hash del resultado', input.ine.resultSha256.toUpperCase(), { mono: true });
  if (input.ine.certificateSha256) row('Hash del certificado', input.ine.certificateSha256.toUpperCase(), { mono: true });

  if (input.ine.checks.length) {
    title('Revisiones del proveedor');
    for (const c of input.ine.checks) {
      ensure(16);
      const ok = c.result.toLowerCase() === 'ok';
      page.drawRectangle({ x: MARGIN, y: y - 4, width, height: 15, color: MIST });
      page.drawText(safe(c.name).slice(0, 80), { x: MARGIN + 6, y, size: 9, font, color: CARBON });
      page.drawText(ok ? 'Correcta' : safe(c.result), { x: MARGIN + width - 70, y, size: 9, font: bold, color: CARBON });
      y -= 17;
    }
  }

  title('Prueba de vida');
  if (input.liveness) {
    row('Proveedor', input.liveness.provider);
    row('Sesión', input.liveness.sessionId, { mono: true });
    row('Decisión', input.liveness.decision);
    row('Fecha', fmt(input.liveness.decidedAt));
    if (input.liveness.resultSha256) row('Hash del resultado', input.liveness.resultSha256.toUpperCase(), { mono: true });
  } else {
    para('No se exigió por separado: la comparación facial contra la selfie la hizo el proveedor de la INE.');
  }

  title('Vinculación criptográfica');
  row('Regla', input.bindingRule, { mono: true });
  row('Hash de la firma', input.bindingHash.toUpperCase(), { mono: true });
  if (input.timestamp) {
    row('Sello de tiempo', `${fmt(new Date(input.timestamp.issuedAt))} (RFC 3161)`);
    row('TSA', input.timestamp.provider);
    row('Hash del sello', input.timestamp.tokenHash.toUpperCase(), { mono: true });
  } else {
    row('Sello de tiempo', 'Sin sello propio de esta firma (lo cubre el sello del expediente).');
  }

  // Fotos
  const embedded: { label: string; img: PDFImage }[] = [];
  for (const im of input.images) {
    try {
      const img = im.mime === 'image/png' ? await pdf.embedPng(im.bytes) : im.mime === 'image/jpeg' ? await pdf.embedJpg(im.bytes) : null;
      if (img) embedded.push({ label: im.label, img });
    } catch {
      /* imagen que pdf-lib no lee (p. ej. WebP): queda su hash en la evidencia */
    }
  }
  if (embedded.length) {
    page = pdf.addPage(A4);
    header(page);
    y = A4[1] - MARGIN - 20;
    title('INE y selfie presentadas');
    const colW = (width - 16) / 2;
    let col = 0;
    let rowTop = y;
    let rowH = 0;
    for (const { label, img } of embedded) {
      const scale = Math.min(colW / img.width, 230 / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      if (col === 0 && rowTop - h - 20 < MARGIN) {
        page = pdf.addPage(A4);
        header(page);
        rowTop = A4[1] - MARGIN - 20;
      }
      const x = MARGIN + col * (colW + 16);
      page.drawText(safe(label), { x, y: rowTop, size: 9, font: bold, color: SLATE });
      page.drawImage(img, { x, y: rowTop - 8 - h, width: w, height: h });
      rowH = Math.max(rowH, h + 24);
      col++;
      if (col === 2) {
        col = 0;
        rowTop -= rowH;
        rowH = 0;
      }
    }
  }

  // Certificado del proveedor, tal cual.
  if (input.providerCertificate) {
    try {
      const cert = await PDFDocument.load(input.providerCertificate, { ignoreEncryption: true });
      const pages = await pdf.copyPages(cert, cert.getPageIndices());
      for (const p of pages) pdf.addPage(p);
    } catch {
      /* certificado ilegible: su hash y el archivo original siguen en la evidencia */
    }
  }

  const total = pdf.getPageCount();
  for (const [i, p] of pdf.getPages().entries()) {
    p.drawText(safe(`Constancia de firma biométrica · ${input.signatureRequestId} · ${i + 1}/${total}`), {
      x: MARGIN,
      y: 22,
      size: 7,
      font,
      color: SLATE,
    });
  }
  return Buffer.from(await pdf.save());
}

/** Etiquetas legibles de lo que Verificamex lee de la INE (`dataOcr`). Lo desconocido se omite. */
const OCR_LABELS: Record<string, string> = {
  first_name: 'Nombre(s)',
  name: 'Nombre(s)',
  nombre: 'Nombre(s)',
  last_name: 'Apellido paterno',
  paternal_last_name: 'Apellido paterno',
  apellido_paterno: 'Apellido paterno',
  second_last_name: 'Apellido materno',
  mothers_last_name: 'Apellido materno',
  maternal_last_name: 'Apellido materno',
  apellido_materno: 'Apellido materno',
  curp: 'CURP',
  elector_key: 'Clave de elector',
  clave_elector: 'Clave de elector',
  birth_date: 'Fecha de nacimiento',
  date_of_birth: 'Fecha de nacimiento',
  fecha_nacimiento: 'Fecha de nacimiento',
  gender: 'Sexo',
  sex: 'Sexo',
  sexo: 'Sexo',
  validity: 'Vigencia',
  vigencia: 'Vigencia',
  expiration_date: 'Vigencia',
  emission_year: 'Año de emisión',
  registration_year: 'Año de registro',
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Del resultado guardado de Verificamex saca la lectura de la INE y cada revisión. */
export function summarizeVerificamex(result: Record<string, unknown> | null): {
  ocr: { label: string; value: string }[];
  checks: { name: string; result: string }[];
  certificate: Buffer | null;
  certificateSha256: string | null;
} {
  const r = isObj(result?.result) ? (result!.result as Obj) : {};
  const v = isObj(r.validation) ? r.validation : {};
  const ocrRaw = isObj(v.dataOcr) ? v.dataOcr : {};
  const seen = new Set<string>();
  const ocr: { label: string; value: string }[] = [];
  for (const [k, val] of Object.entries(ocrRaw)) {
    const label = OCR_LABELS[k.toLowerCase()];
    if (!label || seen.has(label) || (typeof val !== 'string' && typeof val !== 'number')) continue;
    const text = String(val).trim();
    if (!text) continue;
    seen.add(label);
    ocr.push({ label, value: text });
  }
  const info = isObj(v.documentInformation) ? v.documentInformation : {};
  const checks = (Array.isArray(info.documentVerifications) ? info.documentVerifications : [])
    .filter(isObj)
    .map((c) => ({ name: String(c.name ?? c.key ?? 'Revisión'), result: String(c.result ?? '—') }));
  const b64 = typeof r.certificatePdfBase64 === 'string' ? r.certificatePdfBase64 : null;
  return {
    ocr,
    checks,
    certificate: b64 ? Buffer.from(b64, 'base64') : null,
    certificateSha256: typeof r.certificateSha256 === 'string' ? r.certificateSha256 : null,
  };
}
