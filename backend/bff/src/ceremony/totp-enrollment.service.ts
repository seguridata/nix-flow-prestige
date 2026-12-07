import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import QRCode from 'qrcode';
import { PrismaService } from '../prisma/prisma.service';
import { decryptObject, encryptObject, type EncMeta } from '../storage/object-crypto';
import { CollaborationService } from '../collaboration/collaboration.service';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from './totp';

const ISSUER = () => process.env.TOTP_ISSUER?.trim() || 'Prestige SeguriData';

/**
 * Alta de TOTP de un usuario interno: secreto de 160 bits cifrado con la llave maestra (AES-256-GCM, tenant como
 * AAD), confirmación con un código antes de quedar activo y antirreplay por paso de 30 s.
 */
@Injectable()
export class TotpEnrollmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collab: CollaborationService,
  ) {}

  async status(user: { tenantId: string; actorId: string }) {
    const row = await this.prisma.totpEnrollment.findUnique({ where: { tenantId_userId: { tenantId: user.tenantId, userId: user.actorId } } });
    return { enrolled: Boolean(row?.confirmedAt), confirmedAt: row?.confirmedAt ?? null };
  }

  /** Genera (o regenera mientras no esté confirmado) el secreto y devuelve el QR para la app. */
  async begin(user: { tenantId: string; actorId: string; email?: string; name?: string }) {
    const existing = await this.prisma.totpEnrollment.findUnique({ where: { tenantId_userId: { tenantId: user.tenantId, userId: user.actorId } } });
    if (existing?.confirmedAt) {
      throw new ConflictException({ error: 'TOTP_ALREADY_ENROLLED', message: 'Ya tienes una app autenticadora activa; desactívala primero con un código vigente' });
    }
    const secret = newTotpSecret();
    const { ciphertext, enc } = encryptObject(secret, { tenantId: user.tenantId });
    const data = { secretCipher: ciphertext.toString('base64'), secretEnc: enc as unknown as object, confirmedAt: null, lastUsedStep: null };
    await this.prisma.totpEnrollment.upsert({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.actorId } },
      create: { tenantId: user.tenantId, userId: user.actorId, ...data },
      update: data,
    });
    const uri = otpauthUri({ secret, issuer: ISSUER(), account: user.email || user.actorId });
    return {
      otpauthUri: uri,
      qrDataUrl: await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 1, width: 240 }),
      secret: base32Encode(secret),
    };
  }

  async confirm(user: { tenantId: string; actorId: string }, code: string) {
    const row = await this.load(user.tenantId, user.actorId);
    if (row.confirmedAt) throw new ConflictException('La app autenticadora ya estaba confirmada');
    const step = verifyTotp(this.secretOf(row), code);
    if (step == null) throw new ForbiddenException({ error: 'TOTP_INVALID', message: 'El código no coincide; revisa la hora de tu teléfono' });
    await this.prisma.totpEnrollment.updateMany({ where: { id: row.id, tenantId: user.tenantId }, data: { confirmedAt: new Date(), lastUsedStep: step } });
    await this.collab.audit({ actorId: user.actorId, action: 'TOTP_ENROLLED', payload: {}, tenantId: user.tenantId });
    return { enrolled: true };
  }

  /** Desactivar exige un código vigente: quien solo tiene la sesión no puede quitar el segundo factor. */
  async remove(user: { tenantId: string; actorId: string }, code: string) {
    const row = await this.load(user.tenantId, user.actorId);
    if (row.confirmedAt) await this.verifyAndAdvance({ tenantId: user.tenantId, userId: user.actorId, code });
    await this.prisma.totpEnrollment.deleteMany({ where: { id: row.id, tenantId: user.tenantId } });
    await this.collab.audit({ actorId: user.actorId, action: 'TOTP_REMOVED', payload: {}, tenantId: user.tenantId });
    return { enrolled: false };
  }

  /** Verifica un código de un usuario con TOTP confirmado y avanza el paso de forma atómica (antirreplay). */
  async verifyAndAdvance(p: { tenantId: string; userId: string; code: string }): Promise<void> {
    const row = await this.prisma.totpEnrollment.findUnique({ where: { tenantId_userId: { tenantId: p.tenantId, userId: p.userId } } });
    if (!row?.confirmedAt) {
      throw new ConflictException({
        error: 'TOTP_NOT_ENROLLED',
        message: 'No tienes una app autenticadora activa. Actívala en «Mi seguridad» y vuelve a firmar',
      });
    }
    const step = verifyTotp(this.secretOf(row), p.code, { afterStep: row.lastUsedStep });
    if (step == null) throw new ForbiddenException({ error: 'TOTP_INVALID', message: 'El código no es correcto o ya se usó' });
    const advanced = await this.prisma.totpEnrollment.updateMany({
      where: { id: row.id, tenantId: p.tenantId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step },
    });
    if (advanced.count !== 1) throw new ForbiddenException({ error: 'TOTP_INVALID', message: 'El código no es correcto o ya se usó' });
  }

  private async load(tenantId: string, userId: string) {
    const row = await this.prisma.totpEnrollment.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
    if (!row) throw new NotFoundException('No hay alta de app autenticadora; empieza de nuevo');
    return row;
  }

  private secretOf(row: { secretCipher: string; secretEnc: unknown; tenantId: string }): Buffer {
    return decryptObject(Buffer.from(row.secretCipher, 'base64'), row.secretEnc as EncMeta, { tenantId: row.tenantId, requireTenantAad: true });
  }
}
