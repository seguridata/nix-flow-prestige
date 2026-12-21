import { Module } from '@nestjs/common';
import { KeycloakAdminService } from '../onboarding/keycloak-admin.service';
import { PlatformUsersController } from './platform-users.controller';
import { PlatformUsersService } from './platform-users.service';

@Module({
  controllers: [PlatformUsersController],
  providers: [PlatformUsersService, KeycloakAdminService],
})
export class PlatformUsersModule {}
