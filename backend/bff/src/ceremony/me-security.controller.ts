import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { StepUp } from '../auth/step-up.decorator';
import { TotpEnrollmentService } from './totp-enrollment.service';
import { SshKeysService } from './ssh/ssh-keys.service';

export class TotpCodeDto {
  @IsString() @Matches(/^\d{6}$/, { message: 'El código son 6 dígitos' })
  code!: string;
}

export class AddSshKeyDto {
  @IsString() @MaxLength(80)
  label!: string;

  @IsString() @MinLength(40) @MaxLength(4000)
  publicKey!: string;
}

/**
 * «Mi seguridad» del usuario interno: app autenticadora (TOTP) y llaves SSH para firmar. Cambiar factores exige
 * sesión reciente (step-up), como la firma.
 */
@Controller('me')
export class MeSecurityController {
  constructor(
    private readonly totp: TotpEnrollmentService,
    private readonly sshKeys: SshKeysService,
  ) {}

  @Get('security')
  async security(@CurrentUser() user: AuthenticatedUser) {
    return { totp: await this.totp.status(user), sshKeys: await this.sshKeys.list(user) };
  }

  @StepUp(300)
  @Post('totp/begin')
  totpBegin(@CurrentUser() user: AuthenticatedUser) {
    return this.totp.begin({ tenantId: user.tenantId, actorId: user.actorId, email: user.email, name: user.name });
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @StepUp(300)
  @Post('totp/confirm')
  totpConfirm(@CurrentUser() user: AuthenticatedUser, @Body() body: TotpCodeDto) {
    return this.totp.confirm(user, body.code);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @StepUp(300)
  @Post('totp/remove')
  totpRemove(@CurrentUser() user: AuthenticatedUser, @Body() body: TotpCodeDto) {
    return this.totp.remove(user, body.code);
  }

  @Get('ssh-keys')
  listSshKeys(@CurrentUser() user: AuthenticatedUser) {
    return this.sshKeys.list(user);
  }

  @StepUp(300)
  @Post('ssh-keys')
  addSshKey(@CurrentUser() user: AuthenticatedUser, @Body() body: AddSshKeyDto) {
    return this.sshKeys.add(user, body);
  }

  @StepUp(300)
  @Delete('ssh-keys/:id')
  removeSshKey(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.sshKeys.remove(user, id);
  }
}
