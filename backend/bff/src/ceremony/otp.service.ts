import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { OtpChannel } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../notifications/mailer.service';
import { templates } from '../notifications/templates';
import { CollaborationService } from '../collaboration/collaboration.service';
import { TotpEnrollmentService } from './totp-enrollment.service';

/** Vida de un código por correo y de una verificación aún no gastada. */
export const OTP_EMAIL_TTL_MS = 10 * 60_000;
export const OTP_VERIFIED_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
/** Entre dos envíos al mismo firmante de la misma solicitud. */
export const OTP_RESEND_GAP_MS = 60_000;
/** Envíos por firmante y solicitud en una hora. */
export const OTP_MAX_SENDS_PER_HOUR = 5;
/** Tope global por firmante y hora (todas sus solicitudes y sesiones): frena abrir sesiones solo para mandar correos. */
export const OTP_MAX_SENDS_PER_SIGNER_HOUR = 15;

export interface OtpScope {
  tenantId: string;
  signatureRequestId: string;
  /** Firmante ACTUANTE (usuario de la sesión o firmante del enlace). */
  signerId: string;
  /**
   * Sesión de firma: el código se emite para el lote y vale hasta que la sesión venza (`verifiedUntil`). Sin sesión,
   * el reto es de una sola solicitud y se gasta al firmar. Un reto de sesión nunca sirve fuera de ella, ni al revés.
   */
  signingSessionId?: string;
  verifiedUntil?: Date;
}

function codeHash(challengeId: string, code: string): string {
  return createHash('sha256').update(`${challengeId}|${code}`).digest('hex');
}

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `ana.perez@seguridata.com` → `a•••z@seguridata.com`. */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) return '•••';
  const head = user.slice(0, 1);
  const tail = user.length > 2 ? user.slice(-1) : '';
  return `${head}•••${tail}@${domain}`;
}

/**
 * Candado OTP de un paso de firma (ADR-009: verificación, no firma). Mismo ciclo que la passkey: se emite, se
 * verifica (`verifiedAt`) y se GASTA en `sign()` (`consumedAt`) de forma atómica, atado a la solicitud y al firmante.
 *  - EMAIL: código de 6 dígitos con `randomInt` al correo del firmante; solo su hash con el id del reto.
 *  - TOTP: el firmante interno teclea el código de su app; la verificación crea el reto ya verificado.
 */
@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly collab: CollaborationService,
    private readonly totp: TotpEnrollmentService,
  ) {}

  get emailAvailable(): boolean {
    return this.mailer.enabled;
  }

  async sendEmailCode(scope: OtpScope & { email: string | null | undefined; signerName?: string | null; documentTitle: string }) {
    if (!this.mailer.enabled) {
      throw new ServiceUnavailableException({
        error: 'SMTP_NOT_CONFIGURED',
        message: 'El envío de códigos por correo no está configurado (falta SMTP_HOST en el BFF)',
      });
    }
    const email = scope.email?.trim();
    if (!email || !email.includes('@')) {
      throw new ConflictException({ error: 'SIGNER_WITHOUT_EMAIL', message: 'El firmante no tiene correo registrado para recibir el código' });
    }
    const hourAgo = new Date(Date.now() - 3600_000);
    const recent = await this.prisma.signerOtpChallenge.findMany({
      where: scope.signingSessionId
        ? { tenantId: scope.tenantId, signerId: scope.signerId, channel: 'EMAIL', signingSessionId: scope.signingSessionId, createdAt: { gte: hourAgo } }
        : { tenantId: scope.tenantId, signatureRequestId: scope.signatureRequestId, signerId: scope.signerId, channel: 'EMAIL', createdAt: { gte: hourAgo } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (recent[0] && Date.now() - recent[0].createdAt.getTime() < OTP_RESEND_GAP_MS) {
      const wait = Math.ceil((OTP_RESEND_GAP_MS - (Date.now() - recent[0].createdAt.getTime())) / 1000);
      throw new HttpException({ error: 'OTP_RESEND_TOO_SOON', message: `Espera ${wait} s para pedir otro código`, retryAfterSeconds: wait }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (recent.length >= OTP_MAX_SENDS_PER_HOUR) {
      throw new HttpException({ error: 'OTP_SEND_LIMIT', message: 'Pediste demasiados códigos; intenta en una hora' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const allRecent = await this.prisma.signerOtpChallenge.count({
      where: { tenantId: scope.tenantId, signerId: scope.signerId, channel: 'EMAIL', createdAt: { gte: hourAgo } },
    });
    if (allRecent >= OTP_MAX_SENDS_PER_SIGNER_HOUR) {
      throw new HttpException({ error: 'OTP_SEND_LIMIT', message: 'Pediste demasiados códigos; intenta en una hora' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + OTP_EMAIL_TTL_MS);
    const row = await this.prisma.signerOtpChallenge.create({
      data: {
        tenantId: scope.tenantId,
        signatureRequestId: scope.signatureRequestId,
        signerId: scope.signerId,
        channel: 'EMAIL',
        sentTo: email.toLowerCase(),
        expiresAt,
        signingSessionId: scope.signingSessionId ?? null,
      },
    });
    await this.prisma.signerOtpChallenge.updateMany({
      where: { id: row.id, tenantId: scope.tenantId },
      data: { codeHash: codeHash(row.id, code) },
    });
    const mail = templates.otpCode({
      signerName: scope.signerName ?? undefined,
      documentTitle: scope.documentTitle,
      code,
      minutes: OTP_EMAIL_TTL_MS / 60_000,
    });
    try {
      await this.mailer.send({ to: email, subject: mail.subject, html: mail.html });
    } catch (error) {
      // Sin correo no hay código: el reto se invalida para no dejar uno vivo que nadie recibió.
      await this.prisma.signerOtpChallenge.updateMany({ where: { id: row.id, tenantId: scope.tenantId }, data: { expiresAt: new Date() } });
      throw new ServiceUnavailableException({ error: 'OTP_SEND_FAILED', message: `No se pudo enviar el código: ${(error as Error).message}` });
    }
    await this.collab.audit({
      signatureRequestId: scope.signatureRequestId,
      actorId: scope.signerId,
      action: 'OTP_SENT',
      payload: { channel: 'EMAIL', sentTo: maskEmail(email), ...(scope.signingSessionId ? { signingSessionId: scope.signingSessionId } : {}) },
      tenantId: scope.tenantId,
    });
    return { challengeId: row.id, sentTo: maskEmail(email), expiresAt };
  }

  async verifyEmailCode(scope: OtpScope & { challengeId: string; code: string }) {
    const row = await this.prisma.signerOtpChallenge.findFirst({
      where: {
        id: scope.challengeId,
        tenantId: scope.tenantId,
        signerId: scope.signerId,
        channel: 'EMAIL',
        ...(scope.signingSessionId ? { signingSessionId: scope.signingSessionId } : { signatureRequestId: scope.signatureRequestId, signingSessionId: null }),
      },
    });
    if (!row || !row.codeHash) throw new NotFoundException('Código no encontrado; pide uno nuevo');
    if (row.verifiedAt || row.consumedAt) throw new ConflictException('Este código ya se usó');
    if (row.expiresAt.getTime() <= Date.now()) throw new GoneException('El código venció; pide uno nuevo');
    if (row.attempts >= OTP_MAX_ATTEMPTS) {
      throw new HttpException({ error: 'OTP_LOCKED', message: 'Demasiados intentos; pide un código nuevo' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    // El intento se cuenta ANTES de comparar y de forma atómica: dos intentos concurrentes no se saltan el tope.
    const counted = await this.prisma.signerOtpChallenge.updateMany({
      where: { id: row.id, tenantId: scope.tenantId, attempts: { lt: OTP_MAX_ATTEMPTS }, verifiedAt: null },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) {
      throw new HttpException({ error: 'OTP_LOCKED', message: 'Demasiados intentos; pide un código nuevo' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!/^\d{6}$/.test(scope.code) || !sameHex(row.codeHash, codeHash(row.id, scope.code))) {
      throw new ForbiddenException({ error: 'OTP_INVALID', message: 'El código no es correcto', attemptsLeft: Math.max(OTP_MAX_ATTEMPTS - row.attempts - 1, 0) });
    }
    const claimed = await this.prisma.signerOtpChallenge.updateMany({
      where: { id: row.id, tenantId: scope.tenantId, verifiedAt: null, consumedAt: null },
      data: { verifiedAt: new Date(), expiresAt: this.verifiedExpiry(scope) },
    });
    if (claimed.count !== 1) throw new ConflictException('Este código ya se usó');
    await this.collab.audit({
      signatureRequestId: scope.signatureRequestId,
      actorId: scope.signerId,
      action: 'OTP_VERIFIED',
      payload: { channel: 'EMAIL', ...(scope.signingSessionId ? { signingSessionId: scope.signingSessionId } : {}) },
      tenantId: scope.tenantId,
    });
    return { otpVerificationId: row.id };
  }

  /** TOTP: el firmante (usuario interno) teclea el código de su app; queda un reto verificado listo para gastarse. */
  async verifyTotpCode(scope: OtpScope & { code: string }) {
    await this.totp.verifyAndAdvance({ tenantId: scope.tenantId, userId: scope.signerId, code: scope.code });
    const row = await this.prisma.signerOtpChallenge.create({
      data: {
        tenantId: scope.tenantId,
        signatureRequestId: scope.signatureRequestId,
        signerId: scope.signerId,
        channel: 'TOTP',
        verifiedAt: new Date(),
        expiresAt: this.verifiedExpiry(scope),
        signingSessionId: scope.signingSessionId ?? null,
      },
    });
    await this.collab.audit({
      signatureRequestId: scope.signatureRequestId,
      actorId: scope.signerId,
      action: 'OTP_VERIFIED',
      payload: { channel: 'TOTP', ...(scope.signingSessionId ? { signingSessionId: scope.signingSessionId } : {}) },
      tenantId: scope.tenantId,
    });
    return { otpVerificationId: row.id };
  }

  /** Sin sesión: 10 min. Con sesión: lo que dure la sesión. */
  private verifiedExpiry(scope: Pick<OtpScope, 'signingSessionId' | 'verifiedUntil'>): Date {
    if (scope.signingSessionId && scope.verifiedUntil) return scope.verifiedUntil;
    return new Date(Date.now() + OTP_VERIFIED_TTL_MS);
  }

  private usableWhere(scope: OtpScope & { otpVerificationId: string; channel: OtpChannel }) {
    return {
      id: scope.otpVerificationId,
      tenantId: scope.tenantId,
      signatureRequestId: scope.signatureRequestId,
      signerId: scope.signerId,
      channel: scope.channel,
      verifiedAt: { not: null },
      consumedAt: null,
      expiresAt: { gt: new Date() },
      // Un código de sesión de firma solo se usa a través de la sesión.
      signingSessionId: null,
    };
  }

  /**
   * Sesión de firma: ¿hay un código verificado y vigente de este canal para la sesión? No lo gasta: vale para todas
   * las solicitudes del lote hasta que la sesión venza o se cierre. Devuelve cuándo se verificó (para la evidencia).
   */
  async sessionVerification(p: { tenantId: string; signerId: string; signingSessionId: string; channel: OtpChannel }): Promise<{ id: string; verifiedAt: Date } | null> {
    const row = await this.prisma.signerOtpChallenge.findFirst({
      where: {
        tenantId: p.tenantId,
        signerId: p.signerId,
        signingSessionId: p.signingSessionId,
        channel: p.channel,
        verifiedAt: { not: null },
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { verifiedAt: 'desc' },
      select: { id: true, verifiedAt: true },
    });
    return row?.verifiedAt ? { id: row.id, verifiedAt: row.verifiedAt } : null;
  }

  /** Cierra los códigos de una sesión (al cerrarla): ya no sirven para firmar. */
  async closeSession(p: { tenantId: string; signingSessionId: string }): Promise<void> {
    await this.prisma.signerOtpChallenge.updateMany({
      where: { tenantId: p.tenantId, signingSessionId: p.signingSessionId, consumedAt: null },
      data: { consumedAt: new Date() },
    });
  }

  /** Comprueba sin gastar (lo usa el `begin` de MULTILATERAL para no tocar el servicio remoto sin el candado). */
  async assertUsable(scope: OtpScope & { otpVerificationId?: string; channel: OtpChannel }): Promise<void> {
    if (!scope.otpVerificationId) throw this.missing(scope.channel);
    const count = await this.prisma.signerOtpChallenge.count({ where: this.usableWhere({ ...scope, otpVerificationId: scope.otpVerificationId }) });
    if (count !== 1) throw this.invalid();
  }

  /** Gasta la verificación: un solo `updateMany` es la comprobación y el gasto (dos firmas no pueden usarla). */
  async consume(scope: OtpScope & { otpVerificationId?: string; channel: OtpChannel }): Promise<{ channel: OtpChannel; verifiedAt: Date }> {
    if (!scope.otpVerificationId) throw this.missing(scope.channel);
    const updated = await this.prisma.signerOtpChallenge.updateMany({
      where: this.usableWhere({ ...scope, otpVerificationId: scope.otpVerificationId }),
      data: { consumedAt: new Date() },
    });
    if (updated.count !== 1) throw this.invalid();
    const row = await this.prisma.signerOtpChallenge.findFirstOrThrow({ where: { id: scope.otpVerificationId, tenantId: scope.tenantId } });
    return { channel: row.channel, verifiedAt: row.verifiedAt! };
  }

  private missing(channel: OtpChannel) {
    return new ForbiddenException({
      error: 'OTP_REQUIRED',
      message: channel === 'TOTP' ? 'Esta firma exige el código de tu app autenticadora' : 'Esta firma exige el código que llega a tu correo',
      channel,
    });
  }

  private invalid() {
    return new ConflictException({ error: 'OTP_VERIFICATION_INVALID', message: 'La verificación del código no existe, venció, ya se usó o no corresponde a esta firma' });
  }
}
