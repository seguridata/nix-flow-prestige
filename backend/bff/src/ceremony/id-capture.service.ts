import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import type { EncMeta } from '../storage/object-crypto';
import { CollaborationService } from '../collaboration/collaboration.service';
import { sniffContent } from '../attachments/content-sniff';

export const ID_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const ID_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Escaneo de la INE del firmante (frente y reverso). SOLO captura y guarda: no hay OCR ni cotejo con el padrón
 * (sin contrato de validación). Las imágenes se cifran en storage (AES-256-GCM, tenant como AAD; regla dura: nunca
 * en columnas de texto) y entran al expediente de evidencia marcadas `validated: false`.
 */
@Injectable()
export class IdCaptureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly collab: CollaborationService,
  ) {}

  private checkImage(bytes: Buffer | undefined, side: 'frente' | 'reverso'): string {
    if (!bytes?.length) throw new BadRequestException(`Falta la foto del ${side} de la INE`);
    if (bytes.length > ID_IMAGE_MAX_BYTES) throw new BadRequestException(`La foto del ${side} pesa más de 8 MB`);
    const sniff = sniffContent(bytes);
    if (!sniff.ok || !ID_IMAGE_MIMES.has(sniff.mime)) {
      throw new BadRequestException(`La foto del ${side} debe ser JPG, PNG o WebP`);
    }
    return sniff.mime;
  }

  async capture(p: { tenantId: string; signatureRequestId: string; signerId: string; front?: Buffer; back?: Buffer }) {
    const frontMime = this.checkImage(p.front, 'frente');
    const backMime = this.checkImage(p.back, 'reverso');
    const request = await this.prisma.signatureRequest.findFirst({
      where: { id: p.signatureRequestId, tenantId: p.tenantId },
      select: { id: true, status: true, requireIdScan: true, signers: { select: { signerId: true, delegatedTo: true, status: true } } },
    });
    if (!request) throw new NotFoundException('Solicitud de firma no encontrada');
    if (!['PENDIENTE', 'EN_FIRMA'].includes(request.status)) throw new ConflictException('La solicitud ya no admite capturas');
    const signer = request.signers.find((s) => (s.delegatedTo ? s.delegatedTo === p.signerId : s.signerId === p.signerId));
    if (!signer) throw new NotFoundException('No eres firmante de esta solicitud');
    if (signer.status === 'FIRMADO' || signer.status === 'RECHAZADO') throw new ConflictException('Ya actuaste en esta solicitud');

    const prefix = `evidence/${p.tenantId}/ine`;
    const [front, back] = await Promise.all([
      this.storage.putObject({ prefix, filename: `${p.signatureRequestId}-frente`, bytes: p.front!, contentType: frontMime, tenantId: p.tenantId }),
      this.storage.putObject({ prefix, filename: `${p.signatureRequestId}-reverso`, bytes: p.back!, contentType: backMime, tenantId: p.tenantId }),
    ]);
    const previous = await this.prisma.signerIdCapture.findFirst({
      where: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId },
    });
    const data = {
      frontObjectKey: front.objectKey,
      frontEnc: front.enc as unknown as object,
      frontSha256: front.sha256,
      frontMime,
      backObjectKey: back.objectKey,
      backEnc: back.enc as unknown as object,
      backSha256: back.sha256,
      backMime,
      validated: false,
      capturedAt: new Date(),
    };
    const row = previous
      ? await this.prisma.signerIdCapture.update({ where: { id: previous.id, tenantId: p.tenantId }, data })
      : await this.prisma.signerIdCapture.create({
          data: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId, ...data },
        });
    // Una nueva captura reemplaza a la anterior antes de firmar: los objetos viejos se retiran.
    if (previous) {
      await this.storage.deleteObject(previous.frontObjectKey, p.tenantId).catch(() => undefined);
      await this.storage.deleteObject(previous.backObjectKey, p.tenantId).catch(() => undefined);
    }
    await this.collab.audit({
      signatureRequestId: p.signatureRequestId,
      actorId: p.signerId,
      action: 'ID_CAPTURED',
      payload: { document: 'INE', frontSha256: front.sha256, backSha256: back.sha256, validated: false },
      tenantId: p.tenantId,
    });
    return { capturedAt: row.capturedAt, validated: false, frontSha256: front.sha256, backSha256: back.sha256 };
  }

  async status(p: { tenantId: string; signatureRequestId: string; signerId: string }) {
    const row = await this.prisma.signerIdCapture.findFirst({
      where: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId },
      select: { capturedAt: true, validated: true },
    });
    return { captured: Boolean(row), capturedAt: row?.capturedAt ?? null, validated: row?.validated ?? false };
  }

  /** Candado de `sign()`: si la solicitud exige INE, este firmante debe haberla capturado. */
  async assertCaptured(db: Pick<Prisma.TransactionClient, 'signerIdCapture'>, p: { tenantId: string; signatureRequestId: string; signerId: string }) {
    const count = await db.signerIdCapture.count({ where: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId } });
    if (count < 1) {
      throw new ConflictException({ error: 'ID_SCAN_REQUIRED', message: 'Esta firma exige escanear tu INE (frente y reverso) antes de firmar' });
    }
  }

  listForRequest(tenantId: string, signatureRequestId: string) {
    return this.prisma.signerIdCapture.findMany({ where: { tenantId, signatureRequestId }, orderBy: { capturedAt: 'asc' } });
  }

  /** Bytes en claro de una cara (solo para el expediente descargable del tenant). */
  read(tenantId: string, objectKey: string, enc: unknown): Promise<Buffer> {
    return this.storage.getObject(objectKey, enc as EncMeta, tenantId);
  }
}
