import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OtpService } from '../ceremony/otp.service';
import { TotpEnrollmentService } from '../ceremony/totp-enrollment.service';
import { IdCaptureService } from '../ceremony/id-capture.service';
import { VideoSignService } from '../ceremony/video/video-sign.service';
import { SSHSIG_NAMESPACE, sshSigningMessage } from '../ceremony/ssh/sshsig';
import { IdentityVerificationService } from '../ceremony/idv/identity-verification.service';
import { effectiveRule, pendingSteps } from './method-rule';

/** Candado de identidad con proveedor, como lo nombra la ruta: `ine` (Verificamex) o `liveness` (Veriff). */
export const IDENTITY_CHECKS = { ine: 'ine', liveness: 'liveness' } as const;
export type IdentityCheck = keyof typeof IDENTITY_CHECKS;
const PROVIDER_OF = { ine: 'VERIFICAMEX', liveness: 'VERIFF' } as const;

const OPEN = ['PENDIENTE', 'EN_FIRMA'];

/**
 * Pasos previos a la firma que dependen de la solicitud y del firmante ACTUANTE (el de la sesión o el del enlace):
 * código OTP, escaneo de INE, mensaje SSH a firmar y grabación de la videofirma. Los mismos métodos sirven al
 * portal interno y al público; el controlador decide quién es el firmante.
 */
@Injectable()
export class SignatureCeremonyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly totp: TotpEnrollmentService,
    private readonly idCapture: IdCaptureService,
    private readonly video: VideoSignService,
    private readonly idv: IdentityVerificationService,
  ) {}

  private async context(id: string, tenantId: string, actorId: string) {
    const request = await this.prisma.signatureRequest.findFirst({
      where: { id, tenantId },
      include: { signers: true, document: { select: { filename: true, hash: true } } },
    });
    if (!request) throw new NotFoundException('Solicitud de firma no encontrada');
    const signer = request.signers.find((s) => (s.delegatedTo ? s.delegatedTo === actorId : s.signerId === actorId));
    if (!signer) throw new NotFoundException('No eres firmante de esta solicitud');
    return { request, signer };
  }

  private assertOpen(ctx: Awaited<ReturnType<SignatureCeremonyService['context']>>) {
    if (!OPEN.includes(ctx.request.status)) throw new ConflictException({ error: 'REQUEST_CLOSED', message: 'La solicitud ya no admite firmas' });
    if (ctx.signer.status === 'FIRMADO' || ctx.signer.status === 'RECHAZADO') {
      throw new ConflictException({ error: 'SIGNER_DONE', message: 'Ya actuaste en esta solicitud' });
    }
  }

  /**
   * ¿Le falta al firmante la firma biométrica? Entonces la validación de INE (y la prueba de vida, si aplica) son parte
   * de ESA firma, no un candado previo de todas las firmas.
   */
  private biometricPending(ctx: Awaited<ReturnType<SignatureCeremonyService['context']>>): boolean {
    const rule = effectiveRule(ctx.signer.methodRule, ctx.request.methods);
    return pendingSteps(rule, ctx.signer.completedMethods ?? []).some((step) => step.includes('BIOMETRICA'));
  }

  /** ¿Aplica este paso de identidad al firmante? Candado de la solicitud (legado) o parte de su firma biométrica. */
  private checkApplies(ctx: Awaited<ReturnType<SignatureCeremonyService['context']>>, check: IdentityCheck): boolean {
    if (check === 'ine') return ctx.request.requireIneValidation || this.biometricPending(ctx);
    return ctx.request.requireLiveness || (this.biometricPending(ctx) && this.idv.biometricLivenessRequired());
  }

  /** Lo que el firmante tiene que hacer antes de firmar (para armar la ceremonia en la UI). */
  async status(id: string, tenantId: string, actorId: string) {
    const ctx = await this.context(id, tenantId, actorId);
    const idScan = await this.idCapture.status({ tenantId, signatureRequestId: id, signerId: actorId });
    const totp = ctx.request.otpChannel === 'TOTP' ? await this.totp.status({ tenantId, actorId }) : null;
    const scope = { tenantId, signatureRequestId: id, signerId: actorId };
    const [ineValidation, liveness] = await Promise.all([
      this.checkApplies(ctx, 'ine') ? this.idv.status({ ...scope, provider: 'VERIFICAMEX' }) : null,
      this.checkApplies(ctx, 'liveness') ? this.idv.status({ ...scope, provider: 'VERIFF' }) : null,
    ]);
    const biometricPending = this.biometricPending(ctx);
    return {
      otpChannel: ctx.request.otpChannel,
      emailOtpAvailable: this.otp.emailAvailable,
      totpEnrolled: totp ? totp.enrolled : null,
      requireIdScan: ctx.request.requireIdScan,
      idScan,
      requirePasskey: ctx.request.requirePasskey,
      requireIneValidation: ctx.request.requireIneValidation,
      ineValidation,
      requireLiveness: ctx.request.requireLiveness,
      liveness,
      // Firma biométrica: la INE con comparación facial (y la prueba de vida, si aplica) SON esta firma.
      biometric: biometricPending
        ? { ineValidation, liveness: this.idv.biometricLivenessRequired() ? liveness : null }
        : null,
      ssh: ctx.request.methods.includes('SSH')
        ? { namespace: SSHSIG_NAMESPACE, message: sshSigningMessage({ signatureRequestId: id, signerId: actorId, documentHash: ctx.request.document.hash }) }
        : null,
      videoAvailable: ctx.request.methods.includes('VIDEOFIRMA') ? this.video.configured : null,
    };
  }

  async sendOtp(id: string, tenantId: string, actorId: string) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    if (ctx.request.otpChannel !== 'EMAIL') throw new BadRequestException('Esta solicitud no usa código por correo');
    const email = ctx.signer.delegatedTo ? (actorId.includes('@') ? actorId : null) : (ctx.signer.email ?? (actorId.includes('@') ? actorId : null));
    return this.otp.sendEmailCode({
      tenantId,
      signatureRequestId: id,
      signerId: actorId,
      email,
      signerName: ctx.signer.delegatedTo ? ctx.signer.delegatedToName : ctx.signer.name,
      documentTitle: ctx.request.document.filename,
    });
  }

  async verifyOtp(id: string, tenantId: string, actorId: string, body: { code: string; challengeId?: string }) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    if (ctx.request.otpChannel === 'EMAIL') {
      if (!body.challengeId) throw new BadRequestException('Falta el identificador del código enviado');
      return this.otp.verifyEmailCode({ tenantId, signatureRequestId: id, signerId: actorId, challengeId: body.challengeId, code: body.code });
    }
    if (ctx.request.otpChannel === 'TOTP') {
      return this.otp.verifyTotpCode({ tenantId, signatureRequestId: id, signerId: actorId, code: body.code });
    }
    throw new BadRequestException('Esta solicitud no exige código');
  }

  async captureId(id: string, tenantId: string, actorId: string, files: { front?: Buffer; back?: Buffer }) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    return this.idCapture.capture({ tenantId, signatureRequestId: id, signerId: actorId, ...files });
  }

  /** Inicia (o retoma) la validación de INE o la prueba de vida del firmante. */
  async identityStart(id: string, tenantId: string, actorId: string, check: IdentityCheck, restart = false) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    if (!this.checkApplies(ctx, check)) throw new BadRequestException(check === 'ine' ? 'Esta solicitud no exige validar la INE' : 'Esta solicitud no exige prueba de vida');
    return this.idv.start({
      tenantId,
      signatureRequestId: id,
      signerId: actorId,
      provider: PROVIDER_OF[check],
      signerName: (ctx.signer.delegatedTo ? ctx.signer.delegatedToName : ctx.signer.name) ?? 'Firmante',
      documentHash: ctx.request.document.hash,
      restart,
    });
  }

  /** Validación de INE (Verificamex): frente, reverso y selfie tomados en nuestra pantalla. */
  async ineCapture(id: string, tenantId: string, actorId: string, files: { front?: Buffer; back?: Buffer; selfie?: Buffer }) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    if (!this.checkApplies(ctx, 'ine')) throw new BadRequestException('Esta solicitud no exige validar la INE');
    return this.idv.submitIneCapture({ tenantId, signatureRequestId: id, signerId: actorId, ...files });
  }

  /** Prueba de vida (modo api): tomas de la cara hechas en nuestra pantalla. */
  async livenessCapture(id: string, tenantId: string, actorId: string, faces: Buffer[]) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    if (!this.checkApplies(ctx, 'liveness')) throw new BadRequestException('Esta solicitud no exige prueba de vida');
    return this.idv.submitVeriffCapture({ tenantId, signatureRequestId: id, signerId: actorId, faces });
  }

  async videoBegin(id: string, tenantId: string, actorId: string) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    if (!ctx.request.methods.includes('VIDEOFIRMA')) throw new BadRequestException('Esta solicitud no admite videofirma');
    return this.video.begin({ tenantId, signatureRequestId: id, signerId: actorId });
  }

  async videoUpload(id: string, tenantId: string, actorId: string, challengeId: string, video?: Buffer) {
    const ctx = await this.context(id, tenantId, actorId);
    this.assertOpen(ctx);
    return this.video.upload({ tenantId, signatureRequestId: id, signerId: actorId, challengeId, video });
  }
}
