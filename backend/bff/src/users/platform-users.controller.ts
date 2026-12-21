import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, IsArray, IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { ONBOARDING_THROTTLE } from '../common/throttle-tracker';
import { PlatformUsersService, type Caller } from './platform-users.service';

class InviteUserDto {
  @IsString() @MinLength(2) @MaxLength(160) fullName!: string;
  @IsEmail() @MaxLength(254) email!: string;
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(40, { each: true }) roles!: string[];
}

class SetRolesDto {
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(40, { each: true }) roles!: string[];
}

const caller = (u: AuthenticatedUser): Caller => ({
  actorId: u.actorId,
  actorName: u.name,
  sub: u.sub,
  tenantId: u.tenantId,
  tenantUuid: u.tenantUuid,
});

/**
 * Usuarios de la plataforma del tenant (Configuración → Usuarios): invitar, cambiar roles y quitar o devolver el
 * acceso. Solo `admin`, siempre sobre su propio tenant (el de la petición).
 */
@ApiTags('users')
@Roles('admin')
@Controller('users')
export class PlatformUsersController {
  constructor(private readonly users: PlatformUsersService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.users.list(caller(user));
  }

  /** Crea la cuenta (contraseña temporal; se cambia al primer ingreso) y le da acceso con los roles elegidos. */
  @Throttle(ONBOARDING_THROTTLE)
  @Post()
  invite(@Body() body: InviteUserDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.invite(caller(user), body);
  }

  @Put(':userId/roles')
  setRoles(@Param('userId') userId: string, @Body() body: SetRolesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.setRoles(caller(user), userId, body.roles);
  }

  @Post(':userId/disable')
  @HttpCode(200)
  disable(@Param('userId') userId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.users.setActive(caller(user), userId, false);
  }

  @Post(':userId/enable')
  @HttpCode(200)
  enable(@Param('userId') userId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.users.setActive(caller(user), userId, true);
  }
}
