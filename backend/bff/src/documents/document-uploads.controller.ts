import { Body, Controller, Delete, HttpCode, Param, ParseIntPipe, Post, Put, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { UPLOAD_THROTTLE } from '../common/throttle-tracker';
import type { PublicDocument } from './documents.service';
import { DocumentUploadsService, type UploadOwner, type UploadStart } from './document-uploads.service';
import { StartDocumentUploadDto } from './dto';

const owner = (u: AuthenticatedUser): UploadOwner => ({ tenantId: u.tenantId, actorId: u.actorId, actorName: u.name });

/**
 * Subida por partes de un PDF que no cabe en una sola petición del proxy web (Vercel: 4.5 MB).
 * 1) `POST /documents/uploads` con `{ caseId, filename, size }` → `uploadId`, `partBytes`, `totalParts`.
 * 2) `PUT /documents/uploads/:uploadId/parts/:index` con los bytes crudos de cada parte (`application/octet-stream`).
 * 3) `POST /documents/uploads/:uploadId/complete` → el documento, igual que `POST /documents`.
 */
@Controller('documents/uploads')
@Roles('sender', 'admin')
export class DocumentUploadsController {
  constructor(private readonly uploads: DocumentUploadsService) {}

  @Throttle(UPLOAD_THROTTLE)
  @Post()
  start(@Body() dto: StartDocumentUploadDto, @CurrentUser() user: AuthenticatedUser): Promise<UploadStart> {
    return this.uploads.start(owner(user), { caseId: dto.caseId, filename: dto.filename, size: dto.size });
  }

  @Put(':uploadId/parts/:index')
  part(
    @Param('uploadId') uploadId: string,
    @Param('index', ParseIntPipe) index: number,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ received: number }> {
    return this.uploads.putPart(owner(user), uploadId, index, req.body as Buffer);
  }

  @Post(':uploadId/complete')
  complete(@Param('uploadId') uploadId: string, @CurrentUser() user: AuthenticatedUser): Promise<PublicDocument> {
    return this.uploads.complete(owner(user), uploadId);
  }

  @Delete(':uploadId')
  @HttpCode(204)
  abort(@Param('uploadId') uploadId: string, @CurrentUser() user: AuthenticatedUser): Promise<void> {
    return this.uploads.abort(owner(user), uploadId);
  }
}
