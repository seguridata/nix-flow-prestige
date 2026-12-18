import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type CeremonyProofKind =
  | 'PASSKEY_DOCUMENT_BOUND'
  | 'PASSKEY_SESSION_BOUND'
  | 'OTP'
  | 'SSH_SIGNATURE'
  | 'DYNAMIC_SIGNATURE'
  | 'ONE_TIME_CERTIFICATE'
  | 'VIDEO_SIGNATURE'
  | 'NOM151_CONSTANCIA'
  | 'BIOMETRIC_SIGNATURE';

/**
 * Pruebas de ceremonia que entran al manifiesto de evidencia (sección `ceremonies`). Se escriben dentro de la
 * transacción de firma cuando se puede (`db` = `tx`), para que una firma que hace rollback no deje pruebas huérfanas.
 */
@Injectable()
export class CeremonyProofsService {
  constructor(private readonly prisma: PrismaService) {}

  record(
    db: Pick<Prisma.TransactionClient, 'signatureCeremonyProof'> | undefined,
    proof: {
      tenantId: string;
      signatureRequestId: string;
      signerId: string;
      kind: CeremonyProofKind;
      data: Record<string, unknown>;
      objectKey?: string;
      enc?: unknown;
      sha256?: string;
    },
  ) {
    return (db ?? this.prisma).signatureCeremonyProof.create({
      data: {
        tenantId: proof.tenantId,
        signatureRequestId: proof.signatureRequestId,
        signerId: proof.signerId,
        kind: proof.kind,
        data: proof.data as Prisma.InputJsonValue,
        objectKey: proof.objectKey,
        enc: proof.enc === undefined ? undefined : (proof.enc as Prisma.InputJsonValue),
        sha256: proof.sha256,
      },
    });
  }

  listForRequest(tenantId: string, signatureRequestId: string) {
    return this.prisma.signatureCeremonyProof.findMany({
      where: { tenantId, signatureRequestId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}
