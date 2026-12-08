import { Module } from '@nestjs/common';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { EvidenceController } from './evidence.controller';
import { PublicVerificationController } from './public-verification.controller';
import { EvidenceService } from './evidence.service';
import { ManifestSigner } from './manifest-signer';

@Module({
  imports: [WebhooksModule],
  controllers: [EvidenceController, PublicVerificationController],
  providers: [EvidenceService, ManifestSigner],
  exports: [EvidenceService, ManifestSigner],
})
export class EvidenceModule {}
