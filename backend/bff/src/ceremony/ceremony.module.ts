import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { OtpService } from './otp.service';
import { TotpEnrollmentService } from './totp-enrollment.service';
import { IdCaptureService } from './id-capture.service';
import { CeremonyProofsService } from './ceremony-proofs.service';
import { SshKeysService } from './ssh/ssh-keys.service';
import { VideoSignService } from './video/video-sign.service';
import { Transcriber } from './video/transcriber';
import { MeSecurityController } from './me-security.controller';

/**
 * Verificaciones y pruebas de ceremonia de firma: OTP (correo / TOTP), escaneo de INE, llaves SSH, videofirma y
 * las pruebas que entran al manifiesto de evidencia.
 */
@Module({
  imports: [NotificationsModule],
  controllers: [MeSecurityController],
  providers: [OtpService, TotpEnrollmentService, IdCaptureService, CeremonyProofsService, SshKeysService, VideoSignService, Transcriber],
  exports: [OtpService, TotpEnrollmentService, IdCaptureService, CeremonyProofsService, SshKeysService, VideoSignService, Transcriber],
})
export class CeremonyModule {}
