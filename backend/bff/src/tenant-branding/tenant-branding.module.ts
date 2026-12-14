import { Global, Module } from '@nestjs/common';
import { TenantBrandingService } from './tenant-branding.service';

@Global()
@Module({
  providers: [TenantBrandingService],
  exports: [TenantBrandingService],
})
export class TenantBrandingModule {}
