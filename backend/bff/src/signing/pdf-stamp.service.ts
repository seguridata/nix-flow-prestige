import { Injectable, Logger } from '@nestjs/common';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { assertNoPriorSignatureForVisualStamp } from './pdf-signatures';

interface FieldPct {
  page: number;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
}

/** Recuadro de firma del contrato de prueba (coords PDF, origen abajo-izquierda). */
export const DEFAULT_SIGNATURE_BOX = {
  page: 1,
  pdfX: 72,
  pdfY: 118,
  pdfW: 300,
  pdfH: 86,
};

export function boxToFieldPct(pageW: number, pageH: number, box = DEFAULT_SIGNATURE_BOX) {
  return {
    page: box.page,
    xPct: box.pdfX / pageW,
    yPct: (pageH - box.pdfY - box.pdfH) / pageH,
    widthPct: box.pdfW / pageW,
    heightPct: box.pdfH / pageH,
  };
}

@Injectable()
export class PdfStampService {
  private readonly log = new Logger(PdfStampService.name);

  async stampAutograph(
    pdfBytes: Buffer,
    pngBytes: Buffer,
    field?: { page: number; xPct: number; yPct: number; widthPct: number; heightPct: number },
    /** Archivo a incrustar en el MISMO guardado (sobre cifrado de la firma dinámica). */
    attachment?: { name: string; bytes: Buffer; description: string },
  ): Promise<Buffer> {
    // Nunca se traga el error: si el estampado falla, se propaga y el firmante NO queda FIRMADO.
    assertNoPriorSignatureForVisualStamp(pdfBytes);
    {
      const pdf = await PDFDocument.load(pdfBytes);
      const png = await pdf.embedPng(pngBytes);
      const pages = pdf.getPages();
      const pageIndex = Math.min(Math.max((field?.page ?? 1) - 1, 0), pages.length - 1);
      const page = pages[pageIndex];
      const { width, height } = page.getSize();

      const pct = field ?? boxToFieldPct(width, height);
      const boxW = pct.widthPct * width;
      const boxH = pct.heightPct * height;
      const boxX = pct.xPct * width;
      const boxY = height - pct.yPct * height - boxH;

      const imgAspect = png.width / png.height;
      const boxAspect = boxW / Math.max(boxH, 1);
      const pad = Math.min(boxW, boxH) * 0.08;
      const innerW = Math.max(boxW - pad * 2, 8);
      const innerH = Math.max(boxH - pad * 2, 8);
      let drawW: number;
      let drawH: number;
      if (imgAspect > boxAspect) {
        drawW = innerW;
        drawH = drawW / imgAspect;
      } else {
        drawH = innerH;
        drawW = drawH * imgAspect;
      }
      const drawX = boxX + (boxW - drawW) / 2;
      const drawY = boxY + (boxH - drawH) / 2;

      this.log.log(
        `Autógrafa en recuadro x=${boxX.toFixed(1)} y=${boxY.toFixed(1)} ${boxW.toFixed(1)}×${boxH.toFixed(1)}`,
      );
      page.drawImage(png, { x: drawX, y: drawY, width: drawW, height: drawH });
      if (attachment) {
        await pdf.attach(attachment.bytes, attachment.name, {
          mimeType: 'application/json',
          description: attachment.description,
          creationDate: new Date(),
          modificationDate: new Date(),
        });
      }
      return Buffer.from(await pdf.save());
    }
  }

  /**
   * Apariencia VISIBLE de una firma DIGITAL (la firma real es el PKCS#7 PAdES
   * que añade @signpdf; esto es solo la representación gráfica en el recuadro).
   */
  async stampDigitalAppearance(
    pdfBytes: Buffer,
    info: { name: string; subject: string; serialNumber: string; at: Date },
    field?: FieldPct,
  ): Promise<Buffer> {
    assertNoPriorSignatureForVisualStamp(pdfBytes);
    {
      const pdf = await PDFDocument.load(pdfBytes);
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
      const pages = pdf.getPages();
      const pageIndex = Math.min(Math.max((field?.page ?? 1) - 1, 0), pages.length - 1);
      const page = pages[pageIndex];
      const { width, height } = page.getSize();
      const pct = field ?? boxToFieldPct(width, height);

      const boxW = pct.widthPct * width;
      const boxH = pct.heightPct * height;
      const boxX = pct.xPct * width;
      const boxY = height - pct.yPct * height - boxH;
      const pad = 6;
      const green = rgb(0.29, 0.55, 0);

      page.drawRectangle({
        x: boxX,
        y: boxY,
        width: boxW,
        height: boxH,
        borderColor: green,
        borderWidth: 1,
        color: rgb(1, 1, 1),
        opacity: 0.9,
      });
      const lines: [string, boolean][] = [
        ['Firma electrónica — Prestige', true],
        [info.name, true],
        [info.at.toISOString().replace('T', ' ').slice(0, 19) + ' UTC', false],
        [`Cert. ${info.serialNumber.slice(0, 24)}`, false],
      ];
      let ty = boxY + boxH - pad - 8;
      for (const [text, strong] of lines) {
        page.drawText(text.slice(0, 64), {
          x: boxX + pad,
          y: ty,
          size: strong ? 8 : 6.5,
          font: strong ? bold : font,
          color: strong ? rgb(0.1, 0.1, 0.1) : rgb(0.36, 0.4, 0.44),
        });
        ty -= strong ? 11 : 9;
      }
      return Buffer.from(await pdf.save());
    }
  }

  /**
   * QR del verificador público en el margen inferior derecho de cada página, con la URL legible debajo. Va en la
   * copia de ceremonia ANTES de cualquier firma (al crear la solicitud), así que queda cubierto por los PAdES
   * posteriores.
   */
  async stampVerificationQr(pdfBytes: Buffer, url: string, qrPng: Buffer): Promise<Buffer> {
    assertNoPriorSignatureForVisualStamp(pdfBytes);
    const pdf = await PDFDocument.load(pdfBytes);
    const png = await pdf.embedPng(qrPng);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const label = 'Verifica este documento';
    for (const page of pdf.getPages()) {
      const { width } = page.getSize();
      const size = 46;
      const margin = 10;
      const x = width - margin - size;
      const y = margin + 9;
      page.drawRectangle({ x: x - 2, y: y - 2, width: size + 4, height: size + 4, color: rgb(1, 1, 1) });
      page.drawImage(png, { x, y, width: size, height: size });
      const text = url.replace(/^https?:\/\//, '');
      const textSize = 5;
      const textWidth = font.widthOfTextAtSize(text, textSize);
      page.drawText(text, { x: width - margin - textWidth, y: margin, size: textSize, font, color: rgb(0.36, 0.4, 0.44) });
      const labelWidth = font.widthOfTextAtSize(label, 5.5);
      page.drawText(label, { x: x + size - labelWidth, y: y + size + 4, size: 5.5, font, color: rgb(0.1, 0.1, 0.1) });
    }
    return Buffer.from(await pdf.save());
  }
}
