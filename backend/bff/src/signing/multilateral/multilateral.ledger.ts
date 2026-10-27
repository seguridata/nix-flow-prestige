import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { SignedCertificate } from '../signer-adapter';

export interface RegisteredSignature {
  processId: string;
  /** SHA-256 (hex) del PKCS#7: el `signatureHash` de la evidencia. */
  signatureHash: string;
  /** PKCS#7 enviado al servicio, en base64 (público). */
  pkcs7: string;
  certificate: SignedCertificate;
}

/**
 * Libro durable de lo que el servicio multilateral YA tiene registrado. Usa el `PrismaService` directo (no la
 * transacción de firma): así lo escrito sobrevive a un rollback local y un reintento no registra la firma otra
 * vez ni pierde el proceso remoto. Nunca guarda llave, contraseña ni el certificado completo, solo datos públicos.
 */
@Injectable()
export class MultilateralLedger {
  constructor(private readonly prisma: PrismaService) {}

  async registered(signatureRequestId: string, signerId: string): Promise<RegisteredSignature | null> {
    const row = await this.prisma.multilateralSignature.findUnique({
      where: { signatureRequestId_signerId: { signatureRequestId, signerId } },
    });
    if (!row) return null;
    return {
      processId: row.processId,
      signatureHash: row.signatureHash,
      pkcs7: row.pkcs7,
      certificate: row.certificate as unknown as SignedCertificate,
    };
  }

  /** Guarda el proceso remoto en la solicitud apenas se crea (acotado al tenant); no pisa uno que ya exista. */
  async recordProcess(signatureRequestId: string, tenantId: string, processId: string): Promise<void> {
    await this.prisma.signatureRequest.updateMany({
      where: { id: signatureRequestId, tenantId, multilateralProcessId: null },
      data: { multilateralProcessId: processId },
    });
  }

  async recordRegistered(input: RegisteredSignature & { signatureRequestId: string; signerId: string }): Promise<void> {
    const { signatureRequestId, signerId, ...signature } = input;
    await this.prisma.multilateralSignature.upsert({
      where: { signatureRequestId_signerId: { signatureRequestId, signerId } },
      create: { signatureRequestId, signerId, ...signature, certificate: signature.certificate as unknown as Prisma.InputJsonValue },
      update: {},
    });
  }
}
