import { BadRequestException, Body, Controller, Get, Logger, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../auth/public.decorator';
import { Roles } from '../../auth/roles.decorator';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { AuthenticatedUser } from '../../auth/jwt-auth.guard';
import { buildOcspResponse, OCSP_STATUS, ocspErrorResponse } from '../revocation/ocsp-responder';
import { IssuedCertificatesService, REVOCATION_REASONS } from './issued-certificates.service';
import { issuerDer, responderKeys } from './pki-public';

const MAX_REQUEST = 8 * 1024;

/**
 * PKI pública de la CA interna: servicio OCSP (RFC 6960, POST y GET) y certificado de la AC emisora. La administración
 * (lista y revocación) exige rol admin y opera solo en el tenant de quien la pide.
 */
@Controller('pki')
export class PkiController {
  private readonly log = new Logger(PkiController.name);

  constructor(private readonly issued: IssuedCertificatesService) {}

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post('ocsp')
  async ocspPost(@Req() req: Request, @Res() res: Response): Promise<void> {
    const body = Buffer.isBuffer(req.body) ? req.body : null;
    await this.answer(body, res);
  }

  /** GET /pki/ocsp/{base64(DER)} (RFC 6960 apéndice A.1). */
  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('ocsp/:request')
  async ocspGet(@Param('request') encoded: string, @Res() res: Response): Promise<void> {
    let body: Buffer | null = null;
    try {
      body = Buffer.from(decodeURIComponent(encoded), 'base64');
    } catch {
      body = null;
    }
    await this.answer(body, res);
  }

  @Public()
  @Get('ca.der')
  ca(@Res() res: Response): void {
    this.sendCa('firma', res);
  }

  @Public()
  @Get('ca-unico.der')
  caUnico(@Res() res: Response): void {
    this.sendCa('unico', res);
  }

  @Roles('admin')
  @Get('certificates')
  list(@CurrentUser() user: AuthenticatedUser, @Query('signerId') signerId?: string) {
    return this.issued.list(user.tenantId, signerId?.trim() || undefined);
  }

  /** Revoca un certificado del tenant. Desde ese momento el OCSP responde «revocado» y el custodio emite otro. */
  @Roles('admin')
  @Post('certificates/:serial/revoke')
  async revoke(@Param('serial') serial: string, @Body() body: { reason?: string }, @CurrentUser() user: AuthenticatedUser) {
    if (!/^[0-9a-f]{1,64}$/i.test(serial)) throw new BadRequestException('Serie inválida');
    const reason = REVOCATION_REASONS[body?.reason ?? 'sinEspecificar'];
    if (reason === undefined) throw new BadRequestException(`Motivo inválido; usa uno de: ${Object.keys(REVOCATION_REASONS).join(', ')}`);
    const row = await this.issued.revoke(serial, user.tenantId, reason, user.actorId);
    this.log.warn(`Certificado ${row.serial} revocado por ${user.actorId} (tenant ${user.tenantId}, motivo ${reason})`);
    return row;
  }

  private sendCa(which: 'firma' | 'unico', res: Response): void {
    const der = issuerDer(which);
    if (!der) throw new NotFoundException('La CA interna no está configurada');
    res.status(200).setHeader('Content-Type', 'application/pkix-cert').setHeader('Cache-Control', 'public, max-age=86400').end(der);
  }

  private async answer(body: Buffer | null, res: Response): Promise<void> {
    let out: Buffer;
    if (!body?.length || body.length > MAX_REQUEST) {
      out = ocspErrorResponse(OCSP_STATUS.malformedRequest);
    } else {
      try {
        out = await buildOcspResponse(body, responderKeys(), (serial) => this.issued.status(serial));
      } catch (error) {
        this.log.error(`OCSP: ${(error as Error).message}`);
        out = ocspErrorResponse(OCSP_STATUS.internalError);
      }
    }
    // Las respuestas llevan nonce y fecha: no se cachean.
    res.status(200).setHeader('Content-Type', 'application/ocsp-response').setHeader('Cache-Control', 'no-store').end(out);
  }
}
