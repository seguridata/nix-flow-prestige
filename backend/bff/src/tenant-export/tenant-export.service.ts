import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import type { EncMeta } from '../storage/object-crypto';
import { ManifestSigner } from '../evidence/manifest-signer';
import { AuditChainService } from '../collaboration/audit-chain.service';
import {
  exportScope,
  extFor,
  REDACTED_FIELDS,
  REDACTED_JSON_ENC,
  safeName,
  serializeRow,
  sha256Hex,
  SKIPPED_MODELS,
  TENANT_EXPORT_FORMAT,
  type ExportedFile,
  type MissingFile,
  type TenantExportManifest,
} from './tenant-export';

/** Destino del paquete: el controlador lo conecta a un ZIP en streaming; las pruebas, a un mapa en memoria. */
export interface ExportSink {
  add(path: string, data: Buffer): Promise<void>;
}

interface FileRef {
  path: string;
  objectKey: string;
  enc: EncMeta;
}

const PAGE = 500;
/** Filas por archivo .jsonl: un tenant grande no arma un solo búfer gigante en memoria. */
const ROWS_PER_PART = 10_000;

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Exportación completa de un tenant: todas sus filas (con secretos redactados), sus archivos descifrados y un
 * manifiesto firmado con el sha256 de cada pieza. Corre dentro del contexto RLS de la petición: un admin de tenant
 * solo puede leer lo suyo aunque el filtro tuviera un error; el operador de plataforma corre como sistema y depende
 * de los filtros explícitos de abajo (todos por `tenantId` o por la relación con la solicitud).
 */
@Injectable()
export class TenantExportService {
  private readonly log = new Logger(TenantExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly signer: ManifestSigner,
    @Optional() private readonly audit?: AuditChainService,
  ) {}

  async findTenant(idOrSlug: string) {
    const t =
      (await this.prisma.tenant.findUnique({ where: { id: idOrSlug } })) ??
      (await this.prisma.tenant.findUnique({ where: { slug: idOrSlug } }));
    if (!t) throw new NotFoundException(`Tenant ${idOrSlug} no encontrado`);
    return t;
  }

  async export(
    tenantIdOrSlug: string,
    actor: string,
    sink: ExportSink,
    opts: { files?: boolean; now?: Date } = {},
  ): Promise<TenantExportManifest> {
    const tenant = await this.findTenant(tenantIdOrSlug);
    const includeFiles = opts.files !== false;
    const files: ExportedFile[] = [];
    const missingFiles: MissingFile[] = [];
    const counts: Record<string, number> = {};
    const refs: FileRef[] = [];

    const put = async (path: string, data: Buffer) => {
      await sink.add(path, data);
      files.push({ path, sha256: sha256Hex(data), bytes: data.length });
    };

    for (const model of Prisma.dmmf.datamodel.models) {
      const scope = exportScope(model);
      if (!scope) throw new Error(`Exportación: el modelo ${model.name} no tiene regla de alcance (ver tenant-export.ts)`);
      if (scope.kind === 'skip') continue;
      let where: Record<string, unknown>;
      switch (scope.kind) {
        case 'tenant-row': where = { id: tenant.id }; break;
        case 'uuid': where = { tenantId: tenant.id }; break;
        case 'slug': where = { tenantId: tenant.slug }; break;
        case 'relation': where = scope.where(tenant.slug); break;
        case 'by-request-ids': where = { signatureRequestId: { in: await this.requestIds(tenant.slug) } }; break;
      }
      counts[model.name] = await this.dumpModel(model.name, where, put, (row) => {
        if (includeFiles) refs.push(...fileRefs(model.name, row));
      });
    }

    if (includeFiles) {
      for (const ref of refs) {
        try {
          await put(ref.path, await this.storage.getObject(ref.objectKey, ref.enc, tenant.slug));
        } catch (e) {
          // Un objeto perdido no aborta la exportación: queda listado en el manifiesto para que se sepa qué falta.
          missingFiles.push({ path: ref.path, objectKey: ref.objectKey, reason: (e as Error).message });
        }
      }
    }

    const manifest: TenantExportManifest = {
      format: TENANT_EXPORT_FORMAT,
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
      generatedAt: (opts.now ?? new Date()).toISOString(),
      generatedBy: actor,
      includesFiles: includeFiles,
      counts,
      files,
      missingFiles,
      redacted: { fields: { ...REDACTED_FIELDS }, jsonEnc: { ...REDACTED_JSON_ENC }, skippedModels: { ...SKIPPED_MODELS } },
    };
    const signed = this.signer.sign(manifest);
    await sink.add('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
    await sink.add(
      'manifest.sig.json',
      Buffer.from(
        JSON.stringify(
          {
            algorithm: 'Ed25519 sobre el JSON canónico (claves ordenadas) de manifest.json',
            manifestHash: signed.manifestHash,
            signature: signed.signature,
            keyId: signed.keyId,
            publicKeyPem: signed.publicKeyPem,
          },
          null,
          2,
        ),
      ),
    );

    try {
      await this.audit?.append({
        actorId: actor,
        action: 'TENANT_EXPORTED',
        tenantId: tenant.slug,
        payload: { tenantId: tenant.id, manifestHash: signed.manifestHash, files: files.length, missingFiles: missingFiles.length, includesFiles: includeFiles },
      });
    } catch (e) {
      this.log.error(`Auditoría de TENANT_EXPORTED falló para ${tenant.slug}: ${(e as Error).message}`);
    }
    return manifest;
  }

  private async requestIds(slug: string): Promise<string[]> {
    const rows = await this.prisma.signatureRequest.findMany({ where: { tenantId: slug }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  /** Lee el modelo por páginas ordenadas por id y lo escribe en partes .jsonl. Devuelve el número de filas. */
  private async dumpModel(
    model: string,
    where: Record<string, unknown>,
    put: (path: string, data: Buffer) => Promise<void>,
    onRow: (row: Record<string, unknown>) => void,
  ): Promise<number> {
    const delegate = (this.prisma as unknown as Record<string, { findMany(args: unknown): Promise<Record<string, unknown>[]> }>)[lowerFirst(model)];
    let total = 0;
    let part = 1;
    let lines: string[] = [];
    let cursor: string | undefined;
    const flush = async (final: boolean) => {
      if (lines.length === 0 && !(final && part === 1)) return;
      const name = part === 1 && final ? `datos/${model}.jsonl` : `datos/${model}.${String(part).padStart(4, '0')}.jsonl`;
      await put(name, Buffer.from(lines.length ? `${lines.join('\n')}\n` : ''));
      lines = [];
      part += 1;
    };
    for (;;) {
      const rows = await delegate.findMany({
        where,
        orderBy: { id: 'asc' },
        take: PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const row of rows) {
        onRow(row);
        lines.push(JSON.stringify(serializeRow(model, row)));
        total += 1;
        if (lines.length >= ROWS_PER_PART) await flush(false);
      }
      if (rows.length < PAGE) break;
      cursor = rows[rows.length - 1].id as string;
    }
    await flush(true);
    return total;
  }
}

/** Archivos guardados en storage que acompañan a una fila. */
export function fileRefs(model: string, row: Record<string, unknown>): FileRef[] {
  const id = String(row.id);
  const out: FileRef[] = [];
  const add = (path: string, objectKey: unknown, enc: unknown) => {
    if (typeof objectKey === 'string' && objectKey && enc && typeof enc === 'object') out.push({ path, objectKey, enc: enc as EncMeta });
  };
  switch (model) {
    case 'Document': {
      const name = safeName(row.filename as string, 'documento.pdf');
      add(`archivos/documentos/${id}/original-${name}`, row.objectKey, row.enc);
      add(`archivos/documentos/${id}/presentado-${name}`, row.presentedObjectKey, row.presentedEnc);
      break;
    }
    case 'DocumentTemplate':
      add(`archivos/plantillas/${id}/${safeName(`${row.name as string}.pdf`, 'plantilla.pdf')}`, row.objectKey, row.enc);
      break;
    case 'SignerIdCapture':
      add(`archivos/identificaciones/${id}/frente.${extFor(row.frontMime as string)}`, row.frontObjectKey, row.frontEnc);
      add(`archivos/identificaciones/${id}/reverso.${extFor(row.backMime as string)}`, row.backObjectKey, row.backEnc);
      break;
    case 'SignerIdentityVerification':
      add(`archivos/verificaciones-identidad/${id}/resultado.json`, row.resultObjectKey, row.resultEnc);
      break;
    case 'VideoSignChallenge':
      add(`archivos/videos/${id}/video.${extFor(row.videoMime as string)}`, row.videoObjectKey, row.videoEnc);
      break;
    case 'SignatureCeremonyProof':
      add(`archivos/ceremonias/${id}/${safeName(String(row.kind ?? 'prueba').toLowerCase(), 'prueba')}.bin`, row.objectKey, row.enc);
      break;
    case 'OnboardingCase':
      for (const [field, name] of [['ineFront', 'ine-frente'], ['ineBack', 'ine-reverso'], ['selfie', 'selfie']] as const) {
        const ref = row[field] as { key?: unknown; enc?: unknown } | null;
        if (ref) add(`archivos/altas/${id}/${name}.bin`, ref.key, ref.enc);
      }
      break;
  }
  return out;
}
