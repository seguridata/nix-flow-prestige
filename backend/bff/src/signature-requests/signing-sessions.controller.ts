import { Body, Controller, Get, Param, Post, Req, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { StepUp, type StepUpState } from '../auth/step-up.decorator';
import { ID_IMAGE_MAX_BYTES } from '../ceremony/id-capture.service';
import { SigningSessionService } from './signing-session.service';
import { OpenSigningSessionDto, PasskeyFinishDto, SessionOtpVerifyDto } from './dto';

/**
 * Sesión de firma del firmante interno: passkey y código se verifican UNA vez para un lote de solicitudes y luego se
 * firma cada documento con `POST /signature-requests/:id/actions/sign` mandando `signingSessionId`.
 */
@Controller('signing-sessions')
export class SigningSessionsController {
  constructor(private readonly sessions: SigningSessionService) {}

  /**
   * A-11 — la autenticación reciente se exige AQUÍ, al empezar, y no a la mitad: la firma dentro de la sesión ya no
   * vuelve a pedirla. Si el lote exige passkey o código, ese factor (fresco y obligatorio antes de firmar) basta.
   */
  @StepUp(300, { deferred: true })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  open(@Body() body: OpenSigningSessionDto, @CurrentUser() user: AuthenticatedUser, @Req() req?: { stepUp?: StepUpState }) {
    return this.sessions.open({
      tenantId: user.tenantId,
      signerId: user.actorId,
      signatureRequestIds: body.signatureRequestIds,
      stepUp: req?.stepUp,
    });
  }

  @Get(':id')
  status(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.status(id, user.tenantId, user.actorId);
  }

  @Post(':id/passkey/begin')
  passkeyBegin(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.passkeyBegin(id, user.tenantId, user.actorId);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/passkey/finish')
  passkeyFinish(@Param('id') id: string, @Body() body: PasskeyFinishDto, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.passkeyFinish(id, user.tenantId, user.actorId, body);
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post(':id/otp/send')
  otpSend(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.sendOtp(id, user.tenantId, user.actorId);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/otp/verify')
  otpVerify(@Param('id') id: string, @Body() body: SessionOtpVerifyDto, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.verifyOtp(id, user.tenantId, user.actorId, body);
  }

  @Post(':id/id-capture')
  @UseInterceptors(
    FileFieldsInterceptor([{ name: 'front', maxCount: 1 }, { name: 'back', maxCount: 1 }], { limits: { fileSize: ID_IMAGE_MAX_BYTES } }),
  )
  idCapture(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles() files: { front?: Express.Multer.File[]; back?: Express.Multer.File[] },
  ) {
    return this.sessions.captureId(id, user.tenantId, user.actorId, { front: files?.front?.[0]?.buffer, back: files?.back?.[0]?.buffer });
  }

  @Post(':id/close')
  close(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.close(id, user.tenantId, user.actorId);
  }
}
