import { Module } from '@nestjs/common';
import { RealtimeModule } from '../realtime/realtime.module';
import { EvidenceModule } from '../evidence/evidence.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { SigningModule } from '../signing/signing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WebauthnModule } from '../webauthn/webauthn.module';
import { DocumentsModule } from '../documents/documents.module';
import { SignatureRequestsController } from './signature-requests.controller';
import { PublicSignController } from './public-sign.controller';
import { SignatureRequestsService } from './signature-requests.service';
import { SignatureReconcileService } from './signature-reconcile.service';
import { SignatureCeremonyService } from './signature-ceremony.service';
import { CeremonyModule } from '../ceremony/ceremony.module';
import { SigningSessionService } from './signing-session.service';
import { SigningSessionsController } from './signing-sessions.controller';

@Module({
  imports: [RealtimeModule, EvidenceModule, WorkflowModule, SigningModule, NotificationsModule, WebauthnModule, DocumentsModule, CeremonyModule],
  controllers: [SignatureRequestsController, PublicSignController, SigningSessionsController],
  providers: [SignatureRequestsService, SignatureReconcileService, SignatureCeremonyService, SigningSessionService],
  exports: [SignatureRequestsService],
})
export class SignatureRequestsModule {}
