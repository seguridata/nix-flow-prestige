import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { SignedCertificate } from '../signer-adapter';

/** Firma que el servicio multilateral YA tiene registrada. */
export interface RegisteredSignature {
  processId: string;
  /** SHA-256 (hex) del PKCS#7: el `signatureHash` de la evidencia. */
  signatureHash: string;
  /** PKCS#7 enviado al servicio, en base64 (público). */
  pkcs7: string;
  certificate: SignedCertificate;
  /** Certificado del firmante (DER en base64), para consultar su revocación. */
  certificateDer?: string;
}

/** Se pidió el hash al servicio y falta la firma que hace el navegador. */
export interface BegunSignature {
  processId: string;
  /** Hash (hex) que dictó el servicio. */
  hash: string;
  /** Certificado público (DER en base64) para el que se pidió el hash. */
  certificateDer: string;
  certificate: SignedCertificate;
  begunAt: Date;
}

type Key = { signatureRequestId: string; signerId: string; tenantId: string };
/** Toda consulta fija el tenant (ADR-004): la clave única compuesta se acompaña de `tenantId`. */
const whereOf = ({ signatureRequestId, signerId, tenantId }: Key) => ({ signatureRequestId_signerId: { signatureRequestId, signerId }, tenantId });
const asJson = (certificate: SignedCertificate) => certificate as unknown as Prisma.InputJsonValue;

/**
 * Libro durable de lo que el servicio multilateral YA tiene (proceso, hash pedido y firma registrada). Usa el
 * `PrismaService` directo (no la transacción de firma): así lo escrito sobrevive a un rollback local y un reintento
 * no registra la firma otra vez ni pierde el proceso remoto. Solo guarda datos públicos: nunca llave ni contraseña.
 */
@Injectable()
export class MultilateralLedger {
  constructor(private readonly prisma: PrismaService) {}

  async registered(signatureRequestId: string, signerId: string, tenantId: string): Promise<RegisteredSignature | null> {
    const row = await this.prisma.multilateralSignature.findUnique({ where: whereOf({ signatureRequestId, signerId, tenantId }) });
    if (!row || row.state !== 'REGISTERED') return null;
    return {
      processId: row.processId,
      signatureHash: row.signatureHash ?? '',
      pkcs7: row.pkcs7 ?? '',
      certificate: row.certificate as unknown as SignedCertificate,
      ...(row.certificateDer ? { certificateDer: row.certificateDer } : {}),
    };
  }

  /** ¿Alguien de la solicitud ya tiene su firma avanzada registrada en el servicio? */
  async hasRegistered(signatureRequestId: string, tenantId: string): Promise<boolean> {
    const count = await this.prisma.multilateralSignature.count({ where: { signatureRequestId, tenantId, state: 'REGISTERED' } });
    return count > 0;
  }

  async begun(signatureRequestId: string, signerId: string, tenantId: string): Promise<BegunSignature | null> {
    const row = await this.prisma.multilateralSignature.findUnique({ where: whereOf({ signatureRequestId, signerId, tenantId }) });
    if (!row || row.state !== 'BEGUN' || !row.hash || !row.certificateDer) return null;
    return {
      processId: row.processId,
      hash: row.hash,
      certificateDer: row.certificateDer,
      certificate: row.certificate as unknown as SignedCertificate,
      begunAt: row.begunAt ?? row.createdAt,
    };
  }

  /** Guarda el proceso remoto en la solicitud apenas se crea (acotado al tenant); devuelve el que quedó guardado. */
  async recordProcess(signatureRequestId: string, tenantId: string, processId: string): Promise<string> {
    const { count } = await this.prisma.signatureRequest.updateMany({
      where: { id: signatureRequestId, tenantId, multilateralProcessId: null },
      data: { multilateralProcessId: processId },
    });
    if (count > 0) return processId;
    // Otra petición se adelantó: se usa su proceso (el nuestro queda huérfano en el servicio).
    const stored = await this.prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, tenantId },
      select: { multilateralProcessId: true },
    });
    return stored?.multilateralProcessId ?? processId;
  }

  /**
   * Anota el hash pedido. Reemplaza un BEGUN anterior; nunca pisa una firma ya registrada. Dos `begin` simultáneos
   * del mismo firmante (doble clic) ya no terminan en 500: el que pierde la carrera del alta (P2002) actualiza la fila
   * del ganador y queda vigente el último hash pedido, igual que en un reintento secuencial.
   */
  async recordBegun(input: Key & Pick<BegunSignature, 'processId' | 'hash' | 'certificateDer' | 'certificate'>): Promise<void> {
    const { signatureRequestId, signerId, tenantId, processId, hash, certificateDer, certificate } = input;
    const data = { processId, hash, certificateDer, certificate: asJson(certificate), begunAt: new Date() };
    // Solo se reemplaza un BEGUN: un REGISTERED nunca se toca (la condición va en el mismo UPDATE, sin carrera).
    const replaceBegun = () =>
      this.prisma.multilateralSignature.updateMany({ where: { signatureRequestId, signerId, tenantId, state: 'BEGUN' }, data });
    const existing = await this.prisma.multilateralSignature.findUnique({ where: whereOf(input) });
    if (existing) {
      if (existing.state === 'BEGUN') await replaceBegun();
      return;
    }
    try {
      await this.prisma.multilateralSignature.create({ data: { signatureRequestId, signerId, tenantId, state: 'BEGUN', ...data } });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      await replaceBegun();
    }
  }

  /** Descarta un BEGUN (el servicio rechazó la firma): el siguiente `begin` pide un hash nuevo. Nunca toca un REGISTERED. */
  async discardBegun(signatureRequestId: string, signerId: string, tenantId: string): Promise<void> {
    await this.prisma.multilateralSignature.deleteMany({ where: { signatureRequestId, signerId, tenantId, state: 'BEGUN' } });
  }

  /** Convierte el BEGUN en firma registrada; sin BEGUN la crea, y si ya estaba registrada no la pisa. */
  async recordRegistered(input: RegisteredSignature & Key): Promise<void> {
    const { signatureRequestId, signerId, tenantId, ...signature } = input;
    const data = {
      processId: signature.processId,
      signatureHash: signature.signatureHash,
      pkcs7: signature.pkcs7,
      certificate: asJson(signature.certificate),
    };
    const { count } = await this.prisma.multilateralSignature.updateMany({
      where: { signatureRequestId, signerId, tenantId, state: 'BEGUN' },
      data: { ...data, state: 'REGISTERED' },
    });
    if (count > 0) return;
    await this.prisma.multilateralSignature.upsert({
      where: whereOf({ signatureRequestId, signerId, tenantId }),
      create: { signatureRequestId, signerId, tenantId, state: 'REGISTERED', ...data },
      update: {},
    });
  }
}
