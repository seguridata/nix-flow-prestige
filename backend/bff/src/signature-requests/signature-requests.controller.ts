import {
  Body,
  Controller,
  Get,
  Headers,
  Ip,
  Param,
  ParseFilePipeBuilder,
  Post,
  Query,
  Req,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
  ParseEnumPipe,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { assertStepUpOrSigningSession, StepUp, type StepUpState } from '../auth/step-up.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { SignatureRequestsService } from './signature-requests.service';
import { SignatureReconcileService } from './signature-reconcile.service';
import { IDENTITY_CHECKS, SignatureCeremonyService, type IdentityCheck } from './signature-ceremony.service';
import { IDV_IMAGE_MAX_BYTES, IDV_MAX_FACE_FRAMES } from '../ceremony/idv/identity-verification.service';
import { ID_IMAGE_MAX_BYTES } from '../ceremony/id-capture.service';
import { VIDEO_MAX_BYTES } from '../ceremony/video/video-sign.service';
import {
  ConsentAcceptDto,
  CreateSignatureRequestDto,
  DelegateDto,
  EnvelopeTemplateDto,
  ListSignatureRequestsQueryDto,
  MultilateralBeginDto,
  OtpVerifyDto,
  RejectDto,
  ResendInviteDto,
  SignActionDto,
  VideoUploadDto,
  toSignPayload,
  IdentityStartDto,
} from './dto';

const MAX_STROKE_BYTES = 2 * 1024 * 1024; // 2 MB — un PNG de trazo es de ~10–100 KB

@Controller('signature-requests')
export class SignatureRequestsController {
  constructor(
    private readonly signatureRequests: SignatureRequestsService,
    private readonly reconcile: SignatureReconcileService,
    private readonly ceremony: SignatureCeremonyService,
  ) {}

  /** Fase B — fuerza una pasada de reconciliación de firmas asíncronas (sin espera mínima). */
  @Roles('admin')
  @Post('reconcile')
  runReconcile() {
    return this.reconcile.reconcileDue(0);
  }

  @Roles('sender', 'admin')
  @Post()
  create(@Body() body: CreateSignatureRequestDto, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.create({
      ...body,
      requestedBy: user.actorId,
      requestedByName: user.name,
      tenantId: user.tenantId,
    });
  }

  @Get()
  list(@Query() query: ListSignatureRequestsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    // A-07 — quien no es emisor/admin/auditor sólo ve las solicitudes en las que
    // es firmante (o su delegado); nunca las de todo el tenant.
    const privileged = ['sender', 'admin', 'auditor'].some((r) => user.roles.includes(r));
    const signerId = privileged ? query.signerId : user.actorId;
    const requestedBy = privileged ? query.requestedBy : undefined;
    return this.signatureRequests.list(
      signerId,
      query.status,
      query.documentId,
      requestedBy,
      user.tenantId,
      { limit: query.limit, cursor: query.cursor },
    );
  }

  /**
   * Texto de consentimiento de firma. Público a propósito: el titular tiene
   * que poder leerlo antes de aceptar, también desde el portal sin sesión.
   * No devuelve expedientes ni datos de personas.
   */
  @Public()
  @Get('consent')
  consent() {
    return this.signatureRequests.consentText();
  }

  /**
   * Qué métodos de firma están configurados (sí/no y un motivo operativo).
   * Público a propósito para el portal. No incluye llaves, PIN, passphrase
   * ni URL con credenciales.
   */
  @Public()
  @Get('capabilities')
  capabilities() {
    return this.signatureRequests.capabilities();
  }

  /** Verificaciones de identidad con proveedor (INE con Verificamex, prueba de vida con Veriff) y si están configuradas. */
  @Get('identity-providers')
  identityProviders() {
    return this.signatureRequests.identityProviders();
  }

  /** M10 — política de firma efectiva para el tenant del usuario. */
  @Get('policy')
  policy(@CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.signaturePolicy(user.tenantId);
  }

  /** Sprint 5 — plantillas de envelope del tenant. */
  @Get('templates')
  listTemplates(@CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.listTemplates(user.tenantId);
  }

  @Roles('sender', 'admin')
  @Post('templates')
  createTemplate(@Body() body: EnvelopeTemplateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.createTemplate({ ...body, tenantId: user.tenantId });
  }

  @Get(':id/status')
  status(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.getStatus(id, user.tenantId, { actorId: user.actorId, roles: user.roles });
  }

  @Post(':id/actions/consent')
  consentAccept(
    @Param('id') id: string,
    @Body() _body: ConsentAcceptDto,
    @CurrentUser() user: AuthenticatedUser,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.signatureRequests.recordConsent(
      id,
      { signerId: user.actorId, ip, userAgent },
      user.tenantId,
    );
  }

  /**
   * Firma. `multipart/form-data` cuando el método es AUTÓGRAFA (campo `file`
   * con el PNG del trazo); JSON en los demás casos. El firmante sale del token;
   * el trazo nunca viaja ni se persiste como base64.
   */
  // A-11 — la firma exige autenticación de los últimos 5 min, salvo dentro de una sesión de firma (que la exigió al abrirse).
  @StepUp(300, { deferred: true })
  @Post(':id/actions/sign')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_STROKE_BYTES } }))
  sign(
    @Param('id') id: string,
    @Body() body: SignActionDto,
    @CurrentUser() user: AuthenticatedUser,
    @Ip() ip: string,
    @Headers('user-agent') userAgent: string | undefined,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addFileTypeValidator({ fileType: 'image/png' })
        .addMaxSizeValidator({ maxSize: MAX_STROKE_BYTES })
        .build({ fileIsRequired: false }),
    )
    file?: Express.Multer.File,
    @Req() req?: { stepUp?: StepUpState },
  ) {
    assertStepUpOrSigningSession(req?.stepUp, body.signingSessionId);
    return this.signatureRequests.sign(
      id,
      { ...toSignPayload(body), signerId: user.actorId, ip, userAgent },
      file?.buffer,
      user.tenantId,
    );
  }

  /**
   * MULTILATERAL, paso 1: el navegador manda su certificado PÚBLICO y recibe el hash que debe firmar en local.
   * Lleva la misma guarda que firmar (sesión reciente); la llave y la contraseña nunca llegan al BFF.
   */
  @StepUp(300, { deferred: true })
  @Post(':id/multilateral/begin')
  multilateralBegin(
    @Param('id') id: string,
    @Body() body: MultilateralBeginDto,
    @CurrentUser() user: AuthenticatedUser,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
    @Req() req?: { stepUp?: StepUpState },
  ) {
    assertStepUpOrSigningSession(req?.stepUp, body.signingSessionId);
    return this.signatureRequests.beginMultilateral(
      id,
      {
        signerId: user.actorId,
        certificate: body.certificate,
        passkeyAssertionId: body.passkeyAssertionId,
        otpVerificationId: body.otpVerificationId,
        signingSessionId: body.signingSessionId,
        consentAccepted: body.consentAccepted,
        ip,
        userAgent,
      },
      user.tenantId,
    );
  }

  /** Qué pide la ceremonia antes de firmar (código, INE, mensaje SSH, videofirma) para el firmante de la sesión. */
  @Get(':id/ceremony')
  ceremonyStatus(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ceremony.status(id, user.tenantId, user.actorId);
  }

  /** Candado OTP por correo: envía el código de 6 dígitos al correo del firmante. */
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post(':id/otp/send')
  otpSend(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ceremony.sendOtp(id, user.tenantId, user.actorId);
  }

  /** Verifica el código (correo o app autenticadora) y devuelve `otpVerificationId` para firmar. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/otp/verify')
  otpVerify(@Param('id') id: string, @Body() body: OtpVerifyDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ceremony.verifyOtp(id, user.tenantId, user.actorId, body);
  }

  /** Escaneo de la INE (multipart: `front` y `back`). Se guarda cifrado como evidencia SIN validar. */
  @Post(':id/id-capture')
  @UseInterceptors(
    FileFieldsInterceptor([{ name: 'front', maxCount: 1 }, { name: 'back', maxCount: 1 }], { limits: { fileSize: ID_IMAGE_MAX_BYTES } }),
  )
  idCapture(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles() files: { front?: Express.Multer.File[]; back?: Express.Multer.File[] },
  ) {
    return this.ceremony.captureId(id, user.tenantId, user.actorId, { front: files?.front?.[0]?.buffer, back: files?.back?.[0]?.buffer });
  }

  /** Inicia la validación de INE (`ine`, Verificamex) o la prueba de vida (`liveness`, Veriff) del firmante. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/identity/:check/start')
  identityStart(
    @Param('id') id: string,
    @Param('check', new ParseEnumPipe(IDENTITY_CHECKS)) check: IdentityCheck,
    @Body() body: IdentityStartDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ceremony.identityStart(id, user.tenantId, user.actorId, check, body.restart ?? false);
  }

  /** Validación de INE (Verificamex): multipart `front`, `back` y `selfie`. */
  @Throttle({ default: { limit: 4, ttl: 60_000 } })
  @Post(':id/identity/ine/capture')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'front', maxCount: 1 },
        { name: 'back', maxCount: 1 },
        { name: 'selfie', maxCount: 1 },
      ],
      { limits: { fileSize: IDV_IMAGE_MAX_BYTES } },
    ),
  )
  ineCapture(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles() files: { front?: Express.Multer.File[]; back?: Express.Multer.File[]; selfie?: Express.Multer.File[] },
  ) {
    return this.ceremony.ineCapture(id, user.tenantId, user.actorId, {
      front: files?.front?.[0]?.buffer,
      back: files?.back?.[0]?.buffer,
      selfie: files?.selfie?.[0]?.buffer,
    });
  }

  /** Prueba de vida en modo api: 2 a 5 tomas de la cara (multipart `face`). */
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post(':id/identity/liveness/capture')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'face', maxCount: IDV_MAX_FACE_FRAMES }], { limits: { fileSize: IDV_IMAGE_MAX_BYTES } }))
  livenessCapture(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles() files: { face?: Express.Multer.File[] },
  ) {
    return this.ceremony.livenessCapture(id, user.tenantId, user.actorId, (files?.face ?? []).map((f) => f.buffer));
  }

  /** Videofirma: frase aleatoria a leer en cámara. */
  @Post(':id/video/begin')
  videoBegin(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.ceremony.videoBegin(id, user.tenantId, user.actorId);
  }

  /** Videofirma: sube la grabación (campo `file`, WebM o MP4); se transcribe y se compara con la frase. */
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post(':id/video/upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: VIDEO_MAX_BYTES } }))
  videoUpload(
    @Param('id') id: string,
    @Body() body: VideoUploadDto,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.ceremony.videoUpload(id, user.tenantId, user.actorId, body.challengeId, file?.buffer);
  }

  @Post(':id/actions/reject')
  reject(@Param('id') id: string, @Body() body: RejectDto, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.reject(
      id,
      { signerId: user.actorId, reason: body.reason },
      user.tenantId,
    );
  }

  @Roles('sender', 'admin')
  @Post(':id/actions/cancel')
  cancel(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.cancel(id, { actorId: user.actorId }, user.tenantId);
  }

  /** Reenvía a un firmante pendiente su correo con un enlace nuevo. */
  @Roles('sender', 'admin')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/actions/resend')
  resend(@Param('id') id: string, @Body() body: ResendInviteDto, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.resendInvite(id, { signerId: body.signerId, actorId: user.actorId, actorName: user.name }, user.tenantId);
  }

  @Post(':id/actions/delegate')
  delegate(@Param('id') id: string, @Body() body: DelegateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.signatureRequests.delegate(
      id,
      { fromSignerId: user.actorId, ...body },
      user.tenantId,
    );
  }
}
