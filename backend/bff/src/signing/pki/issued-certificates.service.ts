import { X509Certificate } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { runAsSystem } from '../../prisma/tenant-guard';
import { normalizeSerial, type CertStatusRecord } from '../revocation/ocsp-responder';

export type CertificatePurpose = 'FIRMA' | 'UN_SOLO_USO';

/** CRLReason de RFC 5280 que acepta la revocación manual. */
export const REVOCATION_REASONS: Record<string, number> = {
  sinEspecificar: 0,
  llaveComprometida: 1,
  cambioDeAfiliacion: 3,
  reemplazado: 4,
  ceseDeOperacion: 5,
};

/**
 * Registro de los certificados que emite la CA interna. Es la fuente del servicio OCSP propio: un certificado se anota
 * ANTES de entregarse para firmar, así nunca circula uno que el OCSP no conozca.
 */
@Injectable()
export class IssuedCertificatesService {
  constructor(private readonly prisma: PrismaService) {}

  async record(certPem: string, info: { tenantId: string; signerId: string; purpose: CertificatePurpose }): Promise<string> {
    const cert = new X509Certificate(certPem);
    const serial = normalizeSerial(cert.serialNumber);
    await this.prisma.issuedCertificate.create({
      data: {
        serial,
        tenantId: info.tenantId,
        signerId: info.signerId,
        subject: cert.subject.replace(/\n/g, ', '),
        purpose: info.purpose,
        notBefore: new Date(cert.validFrom),
        notAfter: new Date(cert.validTo),
      },
    });
    return serial;
  }

  /** Estado para el OCSP público: consulta en modo sistema porque la petición no trae tenant. */
  async status(serial: string): Promise<CertStatusRecord> {
    const row = await runAsSystem('OCSP público de la CA interna: estado de un certificado por su serie', () =>
      this.prisma.issuedCertificate.findUnique({ where: { serial }, select: { revokedAt: true, revocationReason: true } }),
    );
    if (!row) return { status: 'unknown' };
    return row.revokedAt ? { status: 'revoked', revokedAt: row.revokedAt, reason: row.revocationReason } : { status: 'good' };
  }

  /** ¿Está revocado? (para que el custodio no siga firmando con un certificado revocado). */
  async isRevoked(certPem: string, tenantId: string): Promise<boolean> {
    const serial = normalizeSerial(new X509Certificate(certPem).serialNumber);
    const row = await this.prisma.issuedCertificate.findFirst({ where: { serial, tenantId }, select: { revokedAt: true } });
    return !!row?.revokedAt;
  }

  async list(tenantId: string, signerId?: string) {
    return this.prisma.issuedCertificate.findMany({
      where: { tenantId, ...(signerId ? { signerId } : {}) },
      orderBy: { issuedAt: 'desc' },
      take: 200,
    });
  }

  async revoke(serial: string, tenantId: string, reason: number, revokedBy: string) {
    const normalized = normalizeSerial(serial);
    const row = await this.prisma.issuedCertificate.findFirst({ where: { serial: normalized, tenantId } });
    if (!row) throw new NotFoundException('Certificado no encontrado');
    if (row.revokedAt) return row;
    return this.prisma.issuedCertificate.update({
      where: { serial: normalized, tenantId },
      data: { revokedAt: new Date(), revocationReason: reason, revokedBy },
    });
  }
}
