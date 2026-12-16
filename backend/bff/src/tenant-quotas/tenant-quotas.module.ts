import { Global, Module } from '@nestjs/common';
import { TenantQuotaService } from './tenant-quota.service';

@Global()
@Module({
  providers: [TenantQuotaService],
  exports: [TenantQuotaService],
})
export class TenantQuotasModule {}
