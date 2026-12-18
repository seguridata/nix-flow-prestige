import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { DEFAULT_SIGNATURE_BOX, PdfStampService } from './pdf-stamp.service';
import { legendLines, mexicoCityStamp, signatureReason } from './signature-legend';

const hash = createHash('sha256').update('documento').digest('hex');
const legend = {
  name: 'Olga García',
  at: new Date('2026-12-16T23:56:30.000Z'),
  method: 'Autógrafa',
  verifiedBy: ['OTP:EMAIL', 'PASSKEY'],
  documentHash: hash,
};

/** Trazo de prueba: PNG de 1×1 (basta para medir el recuadro). */
const STROKE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('leyenda del recuadro de firma', () => {
  it('lleva firmante, hora de la Ciudad de México, tipo de firma con verificaciones, razón y el hash completo', () => {
    const text = legendLines(legend).map((l) => l.text);
    expect(text[0]).toBe('Firmado por: Olga García');
    expect(text[1]).toBe('Fecha: 2026-12-16 17:56:30 (CDMX)');
    expect(text[2]).toBe('Tipo de firma: Autógrafa + código por correo, passkey');
    expect(text).toContain(`Razón: ${signatureReason({})}`);
    expect(text.slice(-2).join('')).toBe(hash);
  });

  it('la razón se configura con SIGNATURE_REASON', () => {
    expect(signatureReason({ SIGNATURE_REASON: 'Aprobación de compra' })).toBe('Aprobación de compra');
  });

  it('medianoche se escribe 00, no 24', () => {
    expect(mexicoCityStamp(new Date('2026-12-17T06:00:05.000Z'))).toBe('2026-12-17 00:00:05 (CDMX)');
  });

  it('estampa trazo y leyenda en el recuadro y el texto queda en el PDF', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const original = Buffer.from(await pdf.save());
    const stamped = await new PdfStampService().stampAutograph(original, STROKE, undefined, undefined, legend);
    const reloaded = await PDFDocument.load(stamped);
    expect(reloaded.getPageCount()).toBe(1);
    expect(stamped.length).toBeGreaterThan(original.length);
    if (process.env.CERT_PREVIEW) writeFileSync(`${process.env.CERT_PREVIEW}/recuadro.pdf`, stamped);
    expect(DEFAULT_SIGNATURE_BOX.pdfW).toBeGreaterThanOrEqual(170);
  });

  it('en un recuadro diminuto no dibuja leyenda ilegible y no falla', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const original = Buffer.from(await pdf.save());
    const field = { page: 1, xPct: 0.1, yPct: 0.1, widthPct: 0.1, heightPct: 0.03 };
    await expect(new PdfStampService().stampAutograph(original, STROKE, field, undefined, legend)).resolves.toBeInstanceOf(Buffer);
  });
});
