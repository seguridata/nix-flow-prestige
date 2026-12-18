import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { DocumentsService, type PublicDocument } from './documents.service';
import { DOCUMENT_MAX_BYTES, UPLOAD_PART_BYTES, tooLargeMessage } from './upload-limits';

/** Quién sube: la subida solo la continúa el mismo usuario del mismo tenant. */
export interface UploadOwner {
  tenantId: string;
  actorId: string;
  actorName?: string;
}

interface UploadSession extends UploadOwner {
  id: string;
  caseId: string;
  filename: string;
  size: number;
  partBytes: number;
  totalParts: number;
  received: Set<number>;
  expiresAt: number;
  dir: string;
}

export interface UploadStart {
  uploadId: string;
  partBytes: number;
  totalParts: number;
  maxBytes: number;
  expiresAt: string;
}

/** Solo para pruebas: carpeta y tamaños propios. */
export const DOCUMENT_UPLOADS_OPTIONS = Symbol('DOCUMENT_UPLOADS_OPTIONS');
export interface DocumentUploadsOptions {
  root?: string;
  maxBytes?: number;
  partBytes?: number;
}

const TTL_MS = 15 * 60 * 1000;
/** Subidas abiertas a la vez por usuario: un diálogo sube los archivos uno tras otro. */
const MAX_OPEN_PER_ACTOR = 4;

/**
 * Subida de un PDF por partes. La web (Vercel) no deja pasar peticiones de más de 4.5 MB, así que un PDF grande llega
 * en partes de `UPLOAD_PART_BYTES` por el mismo proxy autenticado; al completarlo se da de alta con
 * `DocumentsService.create`, igual que la subida directa (tipo, cuota, cifrado y auditoría no cambian).
 *
 * Las partes viven en el disco temporal del BFF y caducan a los 15 min. Es un solo proceso: si el BFF se reinicia a
 * media subida, el navegador recibe 404 y el usuario vuelve a subir el archivo.
 */
@Injectable()
export class DocumentUploadsService implements OnModuleDestroy {
  private readonly sessions = new Map<string, UploadSession>();
  private readonly root: string;
  private readonly maxBytes: number;
  private readonly partBytes: number;

  constructor(
    private readonly documents: DocumentsService,
    @Optional() @Inject(DOCUMENT_UPLOADS_OPTIONS) opts?: DocumentUploadsOptions,
  ) {
    this.root = opts?.root ?? join(tmpdir(), 'prestige-document-uploads');
    this.maxBytes = opts?.maxBytes ?? DOCUMENT_MAX_BYTES;
    this.partBytes = opts?.partBytes ?? UPLOAD_PART_BYTES;
  }

  async start(owner: UploadOwner, params: { caseId: string; filename: string; size: number }): Promise<UploadStart> {
    await this.sweep();
    const { size } = params;
    if (!Number.isSafeInteger(size) || size <= 0) throw new BadRequestException('El archivo está vacío');
    if (size > this.maxBytes) throw new PayloadTooLargeException(tooLargeMessage(this.maxBytes));
    const open = [...this.sessions.values()].filter((s) => s.tenantId === owner.tenantId && s.actorId === owner.actorId);
    if (open.length >= MAX_OPEN_PER_ACTOR) {
      throw new ConflictException('Tienes demasiadas subidas en curso. Espera a que terminen e inténtalo de nuevo.');
    }

    const id = randomUUID();
    const dir = join(this.root, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const session: UploadSession = {
      ...owner,
      id,
      caseId: params.caseId,
      filename: params.filename,
      size,
      partBytes: this.partBytes,
      totalParts: Math.ceil(size / this.partBytes),
      received: new Set(),
      expiresAt: Date.now() + TTL_MS,
      dir,
    };
    this.sessions.set(id, session);
    return {
      uploadId: id,
      partBytes: session.partBytes,
      totalParts: session.totalParts,
      maxBytes: this.maxBytes,
      expiresAt: new Date(session.expiresAt).toISOString(),
    };
  }

  async putPart(owner: UploadOwner, uploadId: string, index: number, bytes: Buffer): Promise<{ received: number }> {
    const s = this.own(owner, uploadId);
    if (!Number.isInteger(index) || index < 0 || index >= s.totalParts) throw new BadRequestException('Parte fuera de rango');
    const expected = index === s.totalParts - 1 ? s.size - index * s.partBytes : s.partBytes;
    if (!Buffer.isBuffer(bytes) || bytes.length !== expected) {
      throw new BadRequestException(`La parte ${index + 1} no tiene el tamaño esperado`);
    }
    await writeFile(join(s.dir, String(index)), bytes, { mode: 0o600 });
    s.received.add(index);
    return { received: s.received.size };
  }

  async complete(owner: UploadOwner, uploadId: string): Promise<PublicDocument> {
    const s = this.own(owner, uploadId);
    if (s.received.size !== s.totalParts) {
      throw new BadRequestException(`Faltan partes del archivo (${s.received.size} de ${s.totalParts})`);
    }
    // Se retira antes de armar el archivo: un segundo «complete» no da de alta el documento dos veces.
    this.sessions.delete(s.id);
    try {
      const parts: Buffer[] = [];
      for (let i = 0; i < s.totalParts; i++) parts.push(await readFile(join(s.dir, String(i))));
      const bytes = Buffer.concat(parts);
      if (bytes.length !== s.size) throw new BadRequestException('El archivo llegó incompleto');
      return await this.documents.create({
        caseId: s.caseId,
        filename: s.filename,
        bytes,
        tenantId: s.tenantId,
        actorId: s.actorId,
        actorName: s.actorName,
      });
    } finally {
      await rm(s.dir, { recursive: true, force: true });
    }
  }

  async abort(owner: UploadOwner, uploadId: string): Promise<void> {
    const s = this.own(owner, uploadId);
    this.sessions.delete(s.id);
    await rm(s.dir, { recursive: true, force: true });
  }

  async onModuleDestroy(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }

  /** De otro usuario, de otro tenant o caducada: 404, sin decir cuál. */
  private own(owner: UploadOwner, uploadId: string): UploadSession {
    const s = this.sessions.get(uploadId);
    if (!s || s.tenantId !== owner.tenantId || s.actorId !== owner.actorId || s.expiresAt < Date.now()) {
      throw new NotFoundException('La subida no existe o ya caducó. Vuelve a subir el archivo.');
    }
    return s;
  }

  private async sweep(): Promise<void> {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) {
      if (s.expiresAt >= now) continue;
      this.sessions.delete(s.id);
      await rm(s.dir, { recursive: true, force: true });
    }
  }
}
