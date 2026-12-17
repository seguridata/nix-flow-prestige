import { Controller, ForbiddenException, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../auth/public.decorator';
import { IdentityVerificationService } from './identity-verification.service';

/**
 * Webhook de decisión de Veriff. `@Public()` porque lo llama el proveedor (a través del relay neutro, ver
 * `deploy/idv-relay/`): la autorización es la firma HMAC-SHA256 del cuerpo crudo con la llave compartida y que
 * `x-auth-client` sea nuestra API key. El cuerpo llega CRUDO (parser `raw` en main.ts) para verificar la firma byte a
 * byte. Una sesión que no es nuestra responde 200 para que el proveedor no reintente sin fin.
 * Con `IDV_RELAY_INBOUND_SECRET`, además, solo se acepta lo que reenvía el relay (cabecera `x-relay-secret`).
 */
function relaySecretOk(received: string | undefined): boolean {
  const expected = process.env.IDV_RELAY_INBOUND_SECRET?.trim();
  if (!expected) return true;
  const a = Buffer.from(received ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

@Controller('idv-hooks')
export class IdvHooksController {
  constructor(private readonly idv: IdentityVerificationService) {}

  @Public()
  @SkipThrottle()
  @Post('veriff')
  @HttpCode(200)
  async veriff(
    @Req() req: Request,
    @Headers('x-auth-client') authClient?: string,
    @Headers('x-hmac-signature') signature?: string,
    @Headers('x-relay-secret') relaySecret?: string,
  ) {
    if (!relaySecretOk(relaySecret)) throw new ForbiddenException('Origen no válido');
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    if (!raw) throw new ForbiddenException('Cuerpo no válido');
    const result = await this.idv.handleVeriffWebhook(raw, { authClient, signature });
    if (result === 'rejected') throw new ForbiddenException('Firma no válida');
    return { ok: true };
  }
}
