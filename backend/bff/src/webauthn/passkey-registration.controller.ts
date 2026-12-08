import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { StepUp } from '../auth/step-up.decorator';
import { PasskeyRegistrationService } from './passkey-registration.service';

export class FinishPasskeyRegistrationDto {
  /** Respuesta de `navigator.credentials.create()` serializada por `@simplewebauthn/browser`; la valida la librería. */
  @IsObject()
  response!: Record<string, unknown>;

  @IsOptional() @IsString() @MaxLength(80)
  label?: string;
}

/**
 * Passkeys del usuario interno en «Mi seguridad». Requiere el JWT de Keycloak (sin `@Public()`); todo opera sobre el
 * tenant activo del usuario. Dar de alta o revocar un factor exige sesión reciente (step-up), como TOTP y SSH.
 */
@Controller('me/passkeys')
export class PasskeyRegistrationController {
  constructor(private readonly registration: PasskeyRegistrationService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.registration.list(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @StepUp(300)
  @Post('begin')
  begin(@CurrentUser() user: AuthenticatedUser) {
    return this.registration.beginRegistration(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @StepUp(300)
  @Post('finish')
  finish(@CurrentUser() user: AuthenticatedUser, @Body() body: FinishPasskeyRegistrationDto) {
    return this.registration.finishRegistration(user, body.response as unknown as RegistrationResponseJSON, body.label);
  }

  @StepUp(300)
  @Delete(':id')
  revoke(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.registration.revoke(user, id);
  }
}
