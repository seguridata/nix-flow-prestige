import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { DocumentUploadsController } from './document-uploads.controller';
import { DocumentUploadsService } from './document-uploads.service';

@Module({
  // Uploads va antes: `documents/uploads/...` no debe caer en las rutas `documents/:id` del otro controlador.
  controllers: [DocumentUploadsController, DocumentsController],
  providers: [DocumentsService, DocumentUploadsService],
  exports: [DocumentsService],
})
export class DocumentsModule {}
