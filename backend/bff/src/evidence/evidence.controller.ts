import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import { Public } from '../auth/public.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { EvidenceService } from './evidence.service';

@Controller('evidence')
export class EvidenceController {
  constructor(private readonly evidence: EvidenceService) {}

  /** Expediente probatorio completo en ZIP (PDF firmado + manifiesto + verificador offline). */
  @Get(':manifestId/dossier')
  async dossier(
    @Param('manifestId') manifestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ): Promise<void> {
    const { files, baseName } = await this.evidence.buildDossier(manifestId, user.tenantId);

    const zip = new ZipArchive({ zlib: { level: 9 } });
    const chunks: Buffer[] = [];
    zip.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve, reject) => {
      zip.on('end', () => resolve(Buffer.concat(chunks)));
      zip.on('error', reject);
    });
    // Todo dentro de una carpeta con el folio: al descomprimir no se mezcla con otros expedientes.
    for (const f of files) zip.append(f.content, { name: `${baseName}/${f.path}` });
    await zip.finalize();
    const body = await done;

    res
      .status(200)
      .setHeader('Content-Type', 'application/zip')
      .setHeader('Content-Length', body.length)
      .setHeader('Content-Disposition', `attachment; filename="${baseName}.zip"`)
      .end(body);
  }

  /** Certificado de evidencia en PDF: la versión legible del expediente, con el manifiesto adjunto. */
  @Get(':manifestId/certificate')
  async certificate(
    @Param('manifestId') manifestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ): Promise<void> {
    const { content, folio } = await this.evidence.buildCertificate(manifestId, user.tenantId);
    res
      .status(200)
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Length', content.length)
      .setHeader('Content-Disposition', `attachment; filename="${folio ? `${folio}-certificado-de-evidencia` : `certificado-de-evidencia-${manifestId}`}.pdf"`)
      .end(content);
  }

  @Get('by-request/:signatureRequestId')
  async byRequest(
    @Param('signatureRequestId') signatureRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // 404 idéntico para solicitud ajena y para solicitud sin evidencia (no revela cuál).
    const found = await this.evidence.findByRequest(signatureRequestId, user.tenantId);
    if (!found) throw new NotFoundException('Evidencia no encontrada para esta solicitud');
    return found;
  }

  @Get(':manifestId')
  byManifestId(@Param('manifestId') manifestId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.evidence.findByManifestId(manifestId, user.tenantId);
  }

  /**
   * Verificador público: cualquiera puede recalcular la cadena de un
   * manifiesto a partir de su id. No expone PII ni el contenido del documento,
   * solo `{ valid, mismatches }`.
   */
  @Public()
  @Get(':manifestId/verify')
  verify(@Param('manifestId') manifestId: string) {
    return this.evidence.verify(manifestId);
  }
}
