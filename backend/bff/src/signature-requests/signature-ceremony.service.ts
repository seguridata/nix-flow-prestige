import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OtpService } from '../ceremony/otp.service';
import { TotpEnrollmentService } from '../ceremony/totp-enrollment.service';
import { IdCaptureService } from '../ceremony/id-capture.service';
import { VideoSignService } from '../ceremony/video/video-sign.service';
import { SSHSIG_NAMESPACE, sshSigningMessage } from '../ceremony/ssh/sshsig';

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

  /** Lo que el firmante tiene que hacer antes de firmar (para armar la ceremonia en la UI). */
  async status(id: string, tenantId: string, actorId: string) {
    const ctx = await this.context(id, tenantId, actorId);
    const idScan = await this.idCapture.status({ tenantId, signatureRequestId: id, signerId: actorId });
    const totp = ctx.request.otpChannel === 'TOTP' ? await this.totp.status({ tenantId, actorId }) : null;
    return {
      otpChannel: ctx.request.otpChannel,
      emailOtpAvailable: this.otp.emailAvailable,
      totpEnrolled: totp ? totp.enrolled : null,
      requireIdScan: ctx.request.requireIdScan,
      idScan,
      requirePasskey: ctx.request.requirePasskey,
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
