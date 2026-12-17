import { createHash } from 'node:crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { dynamicStats, escrowKey, parseDynamicSignature, sealDynamicSignature } from '../ceremony/dynamic-signature';
import { PdfStampService } from './pdf-stamp.service';
import { assertNoPriorSignatureForVisualStamp } from './pdf-signatures';
import type { SignCommand, SignResult, SignerAdapter } from './signer-adapter';

/**
 * AUTÓGRAFA — el trazo (PNG de signature_pad) se sella en el recuadro del PDF
 * con pdf-lib y se ata al hash del documento. Devuelve el PDF con la firma
 * incrustada (`signedPdf`).
 *
 * Firma manuscrita dinámica: si llega el trazo con su dinámica (`dynamicSignature`) y hay llave de custodia
 * (`DYNSIG_ESCROW_PUBLIC_KEY`), los datos se cifran para esa llave y el sobre se incrusta en el PDF como archivo
 * adjunto en el mismo guardado; su hash entra a la firma y al manifiesto.
 */
@Injectable()
export class AutographSignerAdapter implements SignerAdapter {
  readonly method = 'AUTOGRAFA' as const;
  private readonly log = new Logger(AutographSignerAdapter.name);

  constructor(private readonly stamp: PdfStampService) {}

  capabilities() {
    let escrow: ReturnType<typeof escrowKey> = null;
    try {
      escrow = escrowKey();
    } catch (error) {
      return { configured: true, reason: `Trazo estático. Firma dinámica desactivada: ${(error as Error).message}` };
    }
    return escrow
      ? { configured: true, reason: 'Trazo + firma dinámica (posición, tiempo y presión) cifrada para la llave de custodia e incrustada en el PDF.' }
      : { configured: true, reason: 'Trazo estático. La firma dinámica se activa con DYNSIG_ESCROW_PUBLIC_KEY.' };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    if (!command.signatureImage?.length) {
      throw new BadRequestException('La firma autógrafa requiere el trazo capturado (campo `file`)');
    }
    // Falla temprano (409) si el PDF ya trae firma PAdES: el estampado la invalidaría.
    assertNoPriorSignatureForVisualStamp(command.pdfBytes);
    const strokeHash = createHash('sha256').update(command.signatureImage).digest('hex');
    const dynamic = parseDynamicSignature(command.dynamicSignature);
    const escrow = dynamic ? escrowKey() : null;
    if (dynamic && !escrow) this.log.warn('Llegó trazo dinámico pero no hay DYNSIG_ESCROW_PUBLIC_KEY: no se guarda (solo el PNG)');
    const sealed =
      dynamic && escrow
        ? sealDynamicSignature(dynamic, escrow, `${command.signatureRequestId}|${command.signerId}|${command.documentHash}`)
        : null;
    const attachmentName = `firma-dinamica-${command.signerId.replace(/[^\w.@-]+/g, '_')}.dynsig.json`;
    const signedPdf = await this.stamp.stampAutograph(
      command.pdfBytes,
      command.signatureImage,
      command.field,
      sealed
        ? { name: attachmentName, bytes: sealed.envelope, description: 'Firma manuscrita dinámica cifrada (prestige-dynsig/v1)' }
        : undefined,
      {
        name: command.signerName?.trim() || command.signerId,
        at: new Date(),
        method: 'Autógrafa',
        verifiedBy: command.verifiedBy,
        documentHash: command.documentHash,
      },
    );
    const envelopeSha256 = sealed ? createHash('sha256').update(sealed.envelope).digest('hex') : undefined;
    const signatureHash = createHash('sha256')
      .update(envelopeSha256 ? `${command.documentHash}:${strokeHash}:${envelopeSha256}` : `${command.documentHash}:${strokeHash}`)
      .digest('hex');
    return {
      algorithm: sealed ? 'SHA-256 + trazo + firma dinámica cifrada (pdf-lib)' : 'SHA-256 + trazo (pdf-lib)',
      signatureHash,
      provider: 'signature_pad',
      signedPdf,
      ...(sealed && escrow && dynamic
        ? {
            proofs: [
              {
                kind: 'DYNAMIC_SIGNATURE' as const,
                sha256: envelopeSha256,
                data: {
                  format: 'prestige-dynsig/v1',
                  embeddedAs: attachmentName,
                  envelopeSha256,
                  plainSha256: sealed.plainSha256,
                  strokePngSha256: strokeHash,
                  escrowKeyId: escrow.kid,
                  encryption: 'RSA-OAEP-256 + AES-256-GCM',
                  ...dynamicStats(dynamic),
                },
              },
            ],
          }
        : {}),
    };
  }
}
