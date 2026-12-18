import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { runAsSystem } from '../prisma/tenant-guard';
import { runWithTenant } from '../prisma/rls';
import { PrismaService } from '../prisma/prisma.service';
import { EvidenceService } from './evidence.service';
import { formatFolio } from '../signature-requests/folio';

const CODE_RE = /^[A-Za-z0-9_-]{16}$/;

/**
 * Verificador público del QR del PDF (`/verificar/<código>` en la web). `@Public()` a propósito: lo abre quien
 * tiene el documento impreso o en PDF. El código es aleatorio (96 bits) y solo devuelve lo que el propio documento
 * ya muestra: título, estado, firmantes (nombre, método, fecha; sin correos) y los hashes para comparar el archivo.
 * Si la solicitud está completa, agrega la verificación del manifiesto de evidencia.
 */
@Throttle({ default: { limit: 30, ttl: 60_000 } })
@Controller('public/verify')
export class PublicVerificationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: EvidenceService,
  ) {}

  @Public()
  @Get(':code')
  async verify(@Param('code') code: string) {
    if (!CODE_RE.test(code)) throw new NotFoundException('Código de verificación no encontrado');
    const scope = await runAsSystem('Verificador público por QR: resolver el tenant del código presentado', () =>
      this.prisma.signatureRequest.findUnique({ where: { verificationCode: code }, select: { id: true, tenantId: true } }),
    );
    if (!scope) throw new NotFoundException('Código de verificación no encontrado');
    return runWithTenant(scope.tenantId, async () => {
      const request = await this.prisma.signatureRequest.findUnique({
        where: { id: scope.id, tenantId: scope.tenantId },
        include: {
          signers: { orderBy: { sortOrder: 'asc' } },
          document: { select: { filename: true, hash: true, presentedHash: true } },
          evidenceManifest: { select: { manifestId: true, createdAt: true, timestampProvider: true, timestampIssuedAt: true } },
        },
      });
      if (!request) throw new NotFoundException('Código de verificación no encontrado');
      const manifest = request.evidenceManifest;
      const verification = manifest ? await this.evidence.verify(manifest.manifestId).catch(() => null) : null;
      return {
        code,
        folio: formatFolio(request.folio),
        documentTitle: request.document.filename,
        status: request.status,
        createdAt: request.createdAt,
        requestedByName: request.requestedByName,
        signers: request.signers.map((s) => ({
          name: s.delegatedTo ? s.delegatedToName ?? s.name : s.name,
          role: s.role,
          status: s.status,
          method: s.usedMethod,
          signedAt: s.signedAt,
        })),
        hashes: {
          /** SHA-256 del PDF original congelado. */
          original: request.document.hash,
          /** SHA-256 de la copia vigente (con QR y firmas incrustadas). */
          current: request.document.presentedHash ?? request.document.hash,
        },
        evidence: manifest
          ? {
              manifestId: manifest.manifestId,
              sealedAt: manifest.createdAt,
              timestampProvider: manifest.timestampProvider,
              timestampIssuedAt: manifest.timestampIssuedAt,
              valid: verification?.valid ?? false,
              checks: verification?.checks ?? null,
              mismatches: verification?.mismatches ?? ['No se pudo verificar el manifiesto'],
            }
          : null,
      };
    });
  }
}
