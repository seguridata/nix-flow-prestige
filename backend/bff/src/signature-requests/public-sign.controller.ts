import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Ip,
  NotFoundException,
  Param,
  ParseFilePipeBuilder,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { runAsSystem } from '../prisma/tenant-guard';
import { PrismaService } from '../prisma/prisma.service';
import { OneTimeLinkService } from '../notifications/one-time-link.service';
import { PasskeyCeremonyService } from '../webauthn/passkey-ceremony.service';
import { DocumentsService } from '../documents/documents.service';
import { allowedMethodsForRequest } from './allowed-methods';
import { allowedMethodsForSigner, effectiveRule, pendingSteps } from './method-rule';
import { SignatureRequestsService } from './signature-requests.service';
import { ConsentAcceptDto, MultilateralBeginDto, PasskeyFinishDto, PublicRejectDto, SignActionDto, multilateralFrom } from './dto';

const MAX_STROKE_BYTES = 2 * 1024 * 1024;

/** Fallos que cuentan para el bloqueo por token: credencial/entrada rechazada, no 404/409/410/429/5xx. */
const LOCKOUT_STATUSES = new Set([400, 401, 403, 422]);

/**
 * M13 / A-12 — portal del firmante externo. `@Public()` es intencional:
 * el firmante no tiene sesión de Keycloak. La autorización es el enlace de
 * un solo uso (32 bytes, solo su SHA-256 en base, con caducidad). Resolver
 * y registrar consentimiento no lo consumen; la firma sí, y de forma
 * atómica. No es una ruta que haya quedado abierta por ahora.
 *
 * Sprint 6 — límite más estricto que el default global (120/min): esta
 * superficie es no autenticada y atada a un secreto de un solo uso, el
 * blanco natural de fuerza bruta contra el token en la URL.
 */
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('public/links')
export class PublicSignController {
  constructor(
    private readonly links: OneTimeLinkService,
    private readonly signatureRequests: SignatureRequestsService,
    private readonly prisma: PrismaService,
    private readonly passkeys: PasskeyCeremonyService,
    private readonly documents: DocumentsService,
  ) {}

  /**
   * Ejecuta una operación que valida credenciales con un enlace vivo y, si
   * falla por entrada/credencial rechazada, suma un intento al enlace. Tras N
   * fallos `resolve` responde 429 (bloqueo temporal) sin consumir el enlace.
   */
  private async guarded<T>(token: string, op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e) {
      if (e instanceof HttpException && LOCKOUT_STATUSES.has(e.getStatus())) {
        await this.links.recordFailure(token).catch(() => undefined);
      }
      throw e;
    }
  }

  private async tenantForLink(signatureRequestId: string): Promise<string> {
    const scope = await runAsSystem('Portal publico: resolver tenant desde enlace de un uso ya validado', () =>
      this.prisma.signatureRequest.findUnique({ where: { id: signatureRequestId }, select: { tenantId: true } }),
    );
    if (!scope?.tenantId) throw new NotFoundException('La solicitud del enlace no existe');
    return scope.tenantId;
  }

  @Public()
  @Get(':token')
  async resolve(@Param('token') token: string) {
    const link = await this.links.resolve(token);
    const request = link.signatureRequestId
      ? await this.prisma.signatureRequest.findUnique({
          where: { id: link.signatureRequestId, tenantId: await this.tenantForLink(link.signatureRequestId) },
          include: { signers: true, document: true },
        })
      : null;
    const signer = request?.signers.find(
      (s) => s.signerId === link.signerId || s.delegatedTo === link.signerId,
    );
    return {
      purpose: link.purpose,
      signerId: link.signerId,
      signatureRequestId: link.signatureRequestId,
      expiresAt: link.expiresAt,
      documentId: request?.documentId ?? null,
      documentTitle: request?.document?.filename ?? null,
      methods: request?.methods ?? [],
      /** Métodos usables hoy: los de la regla del firmante (ADR-009) que permite el estado del PDF. */
      allowedMethodsNow: request ? (signer ? allowedMethodsForSigner(request, signer) : allowedMethodsForRequest(request)) : [],
      /** ADR-009 — pasos de su regla que aún le faltan (cada paso: basta uno de sus métodos). */
      pendingSteps: request && signer ? pendingSteps(effectiveRule(signer.methodRule, request.methods), signer.completedMethods ?? []) : [],
      order: request?.order ?? null,
      status: request?.status ?? null,
      myStatus: signer?.status ?? null,
      signerName: signer?.delegatedToName ?? signer?.name ?? null,
      requestedByName: request?.requestedByName ?? null,
      requirePasskey: request?.requirePasskey ?? false,
    };
  }

  @Public()
  @Post(':token/consent')
  async consent(
    @Param('token') token: string,
    @Body() _body: ConsentAcceptDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    const link = await this.links.resolve(token);
    if (!link.signatureRequestId) throw new BadRequestException('El enlace no tiene solicitud asociada');
    return this.signatureRequests.recordConsentFromPublicLink(link.signatureRequestId, {
      signerId: link.signerId,
      ip,
      userAgent,
    });
  }

  @Public()
  @Post(':token/passkey/begin')
  async passkeyBegin(@Param('token') token: string) {
    const link = await this.links.resolve(token);
    if (!link.signatureRequestId) throw new BadRequestException('El enlace no tiene solicitud asociada');
    return this.passkeys.begin({ signatureRequestId: link.signatureRequestId, signerId: link.signerId, tenantId: await this.tenantForLink(link.signatureRequestId) });
  }

  @Public()
  @Post(':token/passkey/finish')
  async passkeyFinish(@Param('token') token: string, @Body() body: PasskeyFinishDto) {
    // Reafirma que el token sigue vivo (no consumido) antes de dejar
    // verificar una aserción sobre esa ceremonia; no lo consume — eso lo
    // hace `sign()`.
    const link = await this.links.resolve(token);
    if (!link.signatureRequestId) throw new BadRequestException('El enlace no tiene solicitud asociada');
    const tenantId = await this.tenantForLink(link.signatureRequestId);
    // La aserción debe pertenecer al firmante dueño del enlace (no basta con
    // conocer un assertionId ajeno).
    return this.guarded(token, () =>
      this.passkeys.finish({
        assertionId: body.assertionId,
        response: body.response,
        expectedSignerId: link.signerId,
        expectedTenantId: tenantId,
      }),
    );
  }

  @Public()
  @Post(':token/sign')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_STROKE_BYTES } }))
  async sign(
    @Param('token') token: string,
    @Body() body: SignActionDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent: string | undefined,
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addFileTypeValidator({ fileType: 'image/png' })
        .addMaxSizeValidator({ maxSize: MAX_STROKE_BYTES })
        .build({ fileIsRequired: false }),
    )
    file?: Express.Multer.File,
  ) {
    const link = await this.links.resolve(token);
    if (link.purpose !== 'sign' || !link.signatureRequestId) {
      throw new BadRequestException('El enlace no sirve para firmar');
    }
    const signatureRequestId = link.signatureRequestId;
    const result = await this.guarded(token, () =>
      this.signatureRequests.signFromPublicLink(
        signatureRequestId,
        {
          signerId: link.signerId,
          method: body.method,
          consentAccepted: body.consentAccepted,
          biometricSessionId: body.biometricSessionId,
          passkeyAssertionId: body.passkeyAssertionId,
          multilateral: multilateralFrom(body),
          ip,
          userAgent,
        },
        file?.buffer,
      ),
    );
    // ADR-009 — un paso intermedio de la regla (el método usado ya no figura en lo que falta) deja el enlace vivo
    // para el siguiente paso. Una firma asíncrona en curso (el método sigue pendiente) lo consume como antes.
    const partialStep = result.pendingSteps.length > 0 && !result.pendingSteps.some((step) => step.includes(body.method));
    if (!partialStep) await this.links.consume(token);
    // Sólo el estado del propio firmante: nunca el PDF firmado ni datos de otros.
    return {
      status: result.status,
      signedAt: result.signedAt,
      requestStatus: result.requestStatus,
      pendingSteps: result.pendingSteps,
    };
  }

  /**
   * Rechazo por el firmante externo. Mismo mecanismo que `sign`: el enlace de
   * un solo uso es la autorización (resolve => 404/410 si no sirve), el
   * firmante sale del enlace y el tenant de la solicitud ligada. Tras rechazar
   * se consume el enlace. `reject` responde 409 si ya firmó.
   */
  /**
   * MULTILATERAL, paso 1: el firmante del enlace manda su certificado PÚBLICO y recibe el hash que debe firmar en
   * su navegador. No consume el enlace (se consume al firmar) y cuenta como intento si falla. La llave nunca llega aquí.
   */
  @Public()
  @Post(':token/multilateral/begin')
  async multilateralBegin(
    @Param('token') token: string,
    @Body() body: MultilateralBeginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    const link = await this.links.resolve(token);
    if (link.purpose !== 'sign' || !link.signatureRequestId) {
      throw new BadRequestException('El enlace no sirve para firmar');
    }
    const signatureRequestId = link.signatureRequestId;
    return this.guarded(token, () =>
      this.signatureRequests.beginMultilateralFromPublicLink(signatureRequestId, {
        signerId: link.signerId,
        certificate: body.certificate,
        passkeyAssertionId: body.passkeyAssertionId,
        consentAccepted: body.consentAccepted,
        ip,
        userAgent,
      }),
    );
  }

  @Public()
  @Post(':token/reject')
  async reject(@Param('token') token: string, @Body() body: PublicRejectDto) {
    const link = await this.links.resolve(token);
    if (link.purpose !== 'sign' || !link.signatureRequestId) {
      throw new BadRequestException('El enlace no sirve para rechazar');
    }
    await this.signatureRequests.rejectFromPublicLink(link.signatureRequestId, {
      signerId: link.signerId,
      reason: body.reason,
    });
    await this.links.consume(token);
    return { status: 'RECHAZADO' };
  }

  /**
   * Copia firmada para el firmante, desde el enlace del correo de «completado».
   * El enlace es de propósito `download` (no sirve para firmar), tiene ventana
   * de tiempo y NO se consume al descargar: los escáneres de correo abren los
   * enlaces antes que la persona y lo quemarían. Cada descarga queda en la
   * cadena de auditoría. Sólo solicitudes COMPLETADAS con copia de ceremonia.
   */
  @Public()
  @Get(':token/download')
  async download(
    @Param('token') token: string,
    @Res() res: Response,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<void> {
    const link = await this.links.resolve(token, 'download');
    if (!link.signatureRequestId) throw new NotFoundException('El enlace no tiene solicitud asociada');
    const request = await this.prisma.signatureRequest.findUnique({
      where: { id: link.signatureRequestId, tenantId: await this.tenantForLink(link.signatureRequestId) },
      select: { id: true, status: true, documentId: true, document: { select: { tenantId: true } } },
    });
    if (!request || request.status !== 'COMPLETADA') {
      throw new NotFoundException('La copia firmada aún no está disponible');
    }
    const { bytes, filename } = await this.documents.getPresented(request.documentId, request.document.tenantId);
    await this.signatureRequests.recordSignedCopyDownload(request.id, {
      signerId: link.signerId,
      ip,
      userAgent,
    });
    const name = filename.replace(/\.pdf$/i, '') + '-firmado.pdf';
    res
      .status(200)
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Length', bytes.length)
      .setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .end(bytes);
  }
}
