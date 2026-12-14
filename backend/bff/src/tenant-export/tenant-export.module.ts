import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module';
import { EvidenceModule } from '../evidence/evidence.module';
import { TenantExportController } from './tenant-export.controller';
import { TenantExportService } from './tenant-export.service';

@Module({
  imports: [ControlPlaneModule, EvidenceModule],
  controllers: [TenantExportController],
  providers: [TenantExportService],
})
export class TenantExportModule {}
