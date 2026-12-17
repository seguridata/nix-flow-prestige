import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { IdentityProvider, Prisma, SignerIdentityVerification } from '@prisma/client';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { CollaborationService } from '../../collaboration/collaboration.service';
import { sniffContent } from '../../attachments/content-sniff';
import { runAsSystem } from '../../prisma/tenant-guard';
import { runWithTenant } from '../../prisma/rls';
import { VeriffClient, type VeriffDecision } from './veriff.client';
import { VerificamexClient, type VerificamexFlow } from './verificamex.client';
import { relayProblem } from './outbound';

export const IDV_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const IDV_MAX_FACE_FRAMES = 5;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** No se vuelve a preguntar al proveedor más de una vez por este intervalo al consultar el estado. */
const REFRESH_EVERY_MS = 5_000;
const OPEN_STATUSES = ['CREATED', 'SUBMITTED'];

export type IdvStatus = 'CREATED' | 'SUBMITTED' | 'APPROVED' | 'DECLINED' | 'RESUBMIT' | 'EXPIRED' | 'ERROR';

export interface IdvView {
  provider: IdentityProvider;
  status: IdvStatus | null;
  /** Enlace alojado del proveedor (Verificamex, o Veriff en modo `hosted`): abrir en pestaña nueva, sin Referer. */
  url: string | null;
  /** Veriff en modo `api`: faltan las fotos de la cara tomadas en nuestra pantalla. */
  needsCapture: boolean;
  reason: string | null;
  tries: number;
  canRetry: boolean;
  decidedAt: Date | null;
}

export function mapVeriffStatus(status: string | null): IdvStatus | null {
  switch (status) {
    case 'approved':
      return 'APPROVED';
    case 'declined':
      return 'DECLINED';
    case 'resubmission_requested':
      return 'RESUBMIT';
    case 'expired':
    case 'abandoned':
      return 'EXPIRED';
    case 'review':
    case 'submitted':
      return 'SUBMITTED';
    default:
      return null;
  }
}

/** Verificamex da hasta 3 intentos: un ERROR antes del tercero permite reintentar. */
export function mapVerificamexStatus(flow: Pick<VerificamexFlow, 'status' | 'tries'>): IdvStatus | null {
  switch (flow.status) {
    case 'COMPLETED':
      return 'APPROVED';
    case 'PROCESSING':
      return 'SUBMITTED';
    case 'ON_HOLD':
      return 'CREATED';
    case 'ERROR':
      return (flow.tries ?? 3) >= 3 ? 'DECLINED' : 'RESUBMIT';
    default:
      return null;
  }
}

/** UUID con forma v4 derivado de una semilla (el `endUserId` estable que Veriff recomienda, sin revelar ids). */
export function opaqueUuid(seed: string, key: string): string {
  const h = createHmac('sha256', key).update(seed).digest();
  h[6] = (h[6] & 0x0f) | 0x40;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/**
 * Candados de verificación de identidad con proveedor externo (ADR-009: verificaciones separadas de la firma), cada uno
 * por solicitud y exigido antes de cada paso de firma:
 *  - `requireIneValidation` → VERIFICAMEX: validación de la INE (lectura, lista nominal, RENAPO).
 *  - `requireLiveness`      → VERIFF: prueba de vida.
 * Basta un intento APPROVED del firmante en esa solicitud para cada proveedor exigido.
 *
 * Proveedor apagado = falta su configuración: la solicitud no se puede crear con él y aquí se responde 503.
 */
@Injectable()
export class IdentityVerificationService {
  private readonly log = new Logger(IdentityVerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly collab: CollaborationService,
    private readonly veriff: VeriffClient,
    private readonly verificamex: VerificamexClient,
  ) {}

  /** Disponibilidad por proveedor, con el motivo si está apagado (lo muestra la UI de envío). */
  availability(): Record<'VERIFICAMEX' | 'VERIFF', { configured: boolean; reason: string | null }> {
    const relay = relayProblem();
    const of = (problem: string | null) => {
      const reason = problem ?? relay;
      return { configured: reason === null, reason };
    };
    return { VERIFICAMEX: of(this.verificamex.problem), VERIFF: of(this.veriff.problem) };
  }

  /** Para crear una solicitud: el proveedor pedido debe estar configurado. */
  assertProviderUsable(provider: IdentityProvider) {
    const a = this.availability()[provider];
    if (!a.configured) throw new BadRequestException(`La verificación de identidad con ${provider} no está disponible: ${a.reason}`);
  }

  private requireUsable(provider: IdentityProvider) {
    const a = this.availability()[provider];
    if (!a.configured) throw new ServiceUnavailableException(`La verificación de identidad con ${provider} no está disponible: ${a.reason}`);
  }

  private latest(tenantId: string, signatureRequestId: string, signerId: string, provider: IdentityProvider) {
    return this.prisma.signerIdentityVerification.findFirst({
      where: { tenantId, signatureRequestId, signerId, provider },
      orderBy: { createdAt: 'desc' },
    });
  }

  private view(provider: IdentityProvider, row: SignerIdentityVerification | null, url: string | null = null): IdvView {
    const status = (row?.status as IdvStatus | undefined) ?? null;
    return {
      provider,
      status,
      url: status && OPEN_STATUSES.includes(status) ? url : null,
      needsCapture: provider === 'VERIFF' && this.veriff.mode === 'api' && status === 'CREATED',
      reason: row?.reason ?? null,
      tries: row?.tries ?? 0,
      // Un enlace alojado perdido (pestaña cerrada) se recupera iniciando de nuevo.
      canRetry: !status || ['RESUBMIT', 'EXPIRED', 'ERROR'].includes(status) || (status === 'CREATED' && !(provider === 'VERIFF' && this.veriff.mode === 'api')),
      decidedAt: row?.decidedAt ?? null,
    };
  }

  /** Estado del candado para el firmante. Si está abierto, pregunta al proveedor (como respaldo del webhook). */
  async status(p: { tenantId: string; signatureRequestId: string; signerId: string; provider: IdentityProvider }): Promise<IdvView> {
    const approved = await this.prisma.signerIdentityVerification.findFirst({
      where: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId, provider: p.provider, status: 'APPROVED' },
    });
    if (approved) return this.view(p.provider, approved);
    let row = await this.latest(p.tenantId, p.signatureRequestId, p.signerId, p.provider);
    let url: string | null = null;
    if (row && OPEN_STATUSES.includes(row.status) && this.availability()[p.provider].configured) {
      const fresh = Date.now() - row.updatedAt.getTime() < REFRESH_EVERY_MS;
      // Una sesión de Veriff sin enviar no tiene decisión que consultar.
      if (!(row.provider === 'VERIFF' && row.status === 'CREATED') && (!fresh || row.provider === 'VERIFICAMEX')) {
        try {
          const r = await this.refresh(row);
          row = r.row;
          url = r.url;
        } catch (e) {
          this.log.warn(`No se pudo consultar ${row.provider} (${row.id}): ${(e as Error).message}`);
        }
      }
    }
    return this.view(p.provider, row, url);
  }

  /** Inicia (o reanuda) la verificación del firmante. */
  async start(p: {
    tenantId: string;
    signatureRequestId: string;
    signerId: string;
    provider: IdentityProvider;
    signerName: string;
    curp?: string | null;
    documentHash: string;
    /** Iniciar de nuevo aunque haya una sesión abierta (enlace alojado perdido). */
    restart?: boolean;
  }): Promise<IdvView> {
    this.requireUsable(p.provider);
    const current = await this.status(p);
    if (current.status === 'APPROVED') return current;
    const row = await this.latest(p.tenantId, p.signatureRequestId, p.signerId, p.provider);

    if (p.provider === 'VERIFF') {
      // Sesión abierta: en modo api se suben las fotos; enviada, se espera la decisión. En hosted se puede reabrir.
      if (row && (row.status === 'SUBMITTED' || (row.status === 'CREATED' && (this.veriff.mode === 'api' || !p.restart)))) return current;
      const publicRef = randomBytes(16).toString('hex');
      const endUserId = opaqueUuid(`${p.tenantId}|${p.signatureRequestId}|${p.signerId}`, process.env.VERIFF_SHARED_SECRET ?? '');
      const { sessionId, url } = await this.veriff.createSession({ vendorData: publicRef, endUserId });
      const created = await this.prisma.signerIdentityVerification.create({
        data: {
          tenantId: p.tenantId,
          signatureRequestId: p.signatureRequestId,
          signerId: p.signerId,
          provider: 'VERIFF',
          providerRef: sessionId,
          publicRef,
          status: 'CREATED',
          tries: (row?.tries ?? 0) + 1,
        },
      });
      await this.audit(created, 'IDENTITY_VERIFICATION_STARTED', { mode: this.veriff.mode });
      return this.view('VERIFF', created, url);
    }

    // VERIFICAMEX
    if (row && OPEN_STATUSES.includes(row.status) && current.url && !p.restart) return current;
    if (row && row.status === 'RESUBMIT' && row.providerSignerRef) {
      const flow = await this.verificamex.retry(row.providerSignerRef, row.providerRef);
      const updated = await this.prisma.signerIdentityVerification.update({
        where: { id: row.id, tenantId: p.tenantId },
        data: { status: mapVerificamexStatus(flow) ?? 'CREATED', tries: flow.tries ?? row.tries + 1, reason: null },
      });
      await this.audit(updated, 'IDENTITY_VERIFICATION_STARTED', { retry: true });
      return this.view('VERIFICAMEX', updated, flow.url);
    }
    const publicRef = randomBytes(16).toString('hex');
    const pdf = await constanciaPdf(publicRef, p.documentHash);
    const { documentId, signatureId } = await this.verificamex.createSignerDocument({
      ref: publicRef,
      name: p.signerName,
      curp: p.curp,
      pdf,
      filename: `verificacion-${publicRef.slice(0, 12)}.pdf`,
    });
    const flow = await this.verificamex.createFlow(signatureId);
    const created = await this.prisma.signerIdentityVerification.create({
      data: {
        tenantId: p.tenantId,
        signatureRequestId: p.signatureRequestId,
        signerId: p.signerId,
        provider: 'VERIFICAMEX',
        providerRef: flow.flowId,
        providerSignerRef: signatureId,
        providerDocumentRef: documentId,
        publicRef,
        status: mapVerificamexStatus(flow) ?? 'CREATED',
        tries: flow.tries ?? 1,
      },
    });
    await this.audit(created, 'IDENTITY_VERIFICATION_STARTED', {});
    return this.view('VERIFICAMEX', created, flow.url);
  }

  private checkImage(bytes: Buffer | undefined, what: string): string {
    if (!bytes?.length) throw new BadRequestException(`Falta la foto: ${what}`);
    if (bytes.length > IDV_IMAGE_MAX_BYTES) throw new BadRequestException(`La foto (${what}) pesa más de 8 MB`);
    const sniff = sniffContent(bytes);
    if (!sniff.ok || !IMAGE_MIMES.has(sniff.mime)) throw new BadRequestException(`La foto (${what}) debe ser JPG, PNG o WebP`);
    return sniff.mime;
  }

  /**
   * Veriff en modo `api`: sube las tomas de la cara capturadas en nuestra pantalla (varias, como recomienda Veriff para
   * la prueba de vida) y pasa la sesión a revisión. Las fotos no se guardan aquí: solo su SHA-256 en la bitácora.
   */
  async submitVeriffCapture(p: { tenantId: string; signatureRequestId: string; signerId: string; faces: Buffer[] }): Promise<IdvView> {
    this.requireUsable('VERIFF');
    if (this.veriff.mode !== 'api') throw new BadRequestException('La prueba de vida se hace en el flujo del proveedor (modo hosted)');
    if (p.faces.length < 2) throw new BadRequestException('Faltan tomas de la cara (mínimo 2)');
    if (p.faces.length > IDV_MAX_FACE_FRAMES) throw new BadRequestException(`Máximo ${IDV_MAX_FACE_FRAMES} tomas de la cara`);
    const faces = p.faces.map((b, i) => ({ bytes: b, mime: this.checkImage(b, `toma ${i + 1}`) }));
    const row = await this.latest(p.tenantId, p.signatureRequestId, p.signerId, 'VERIFF');
    if (!row || row.status !== 'CREATED') {
      throw new ConflictException({ error: 'IDV_NO_OPEN_SESSION', message: 'No hay una verificación abierta para subir fotos; iníciala de nuevo' });
    }
    for (const f of faces) await this.veriff.uploadMedia(row.providerRef, 'face', f.bytes, f.mime);
    await this.veriff.submit(row.providerRef);
    const updated = await this.prisma.signerIdentityVerification.update({ where: { id: row.id, tenantId: p.tenantId }, data: { status: 'SUBMITTED' } });
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    await this.audit(updated, 'IDENTITY_VERIFICATION_SUBMITTED', {
      faceSha256: faces.map((f) => sha(f.bytes)),
    });
    return this.view('VERIFF', updated);
  }

  /** Pregunta al proveedor y aplica lo que responda. */
  private async refresh(row: SignerIdentityVerification): Promise<{ row: SignerIdentityVerification; url: string | null }> {
    if (row.provider === 'VERIFF') {
      const d = await this.veriff.decision(row.providerRef);
      return { row: d ? await this.applyVeriff(row, d) : row, url: null };
    }
    if (!row.providerSignerRef) return { row, url: null };
    const flow = await this.verificamex.getFlow(row.providerSignerRef, row.providerRef);
    return { row: await this.applyVerificamex(row, flow), url: flow.url };
  }

  private async applyVeriff(row: SignerIdentityVerification, d: VeriffDecision) {
    const status = mapVeriffStatus(d.status);
    if (!status) return row;
    return this.apply(row, status, { code: d.code === null ? null : String(d.code), reason: d.reason, raw: d.raw });
  }

  private async applyVerificamex(row: SignerIdentityVerification, flow: VerificamexFlow) {
    const status = mapVerificamexStatus(flow);
    if (!status) return row;
    return this.apply(row, status, { code: flow.status, reason: flow.errorMessage, raw: { flow: flow.raw, details: flow.details } }, flow.tries);
  }

  /** Guarda el resultado (cifrado) y deja bitácora. Una fila APPROVED ya no cambia. */
  private async apply(
    row: SignerIdentityVerification,
    status: IdvStatus,
    r: { code: string | null; reason: string | null; raw: unknown },
    tries?: number | null,
  ): Promise<SignerIdentityVerification> {
    if (row.status === 'APPROVED') return row;
    if (status === row.status && !['APPROVED', 'DECLINED', 'RESUBMIT', 'EXPIRED'].includes(status)) {
      if (tries && tries !== row.tries) return this.prisma.signerIdentityVerification.update({ where: { id: row.id, tenantId: row.tenantId }, data: { tries } });
      return row;
    }
    const terminal = ['APPROVED', 'DECLINED', 'RESUBMIT', 'EXPIRED'].includes(status);
    let stored: { objectKey: string; enc: unknown; sha256: string } | null = null;
    if (terminal) {
      const bytes = Buffer.from(JSON.stringify({ provider: row.provider, providerRef: row.providerRef, status, result: r.raw }), 'utf8');
      const put = await this.storage.putObject({
        prefix: `evidence/${row.tenantId}/idv`,
        filename: `${row.signatureRequestId}-${row.id}.json`,
        bytes,
        contentType: 'application/json',
        tenantId: row.tenantId,
      });
      stored = { objectKey: put.objectKey, enc: put.enc, sha256: put.sha256 };
    }
    const updated = await this.prisma.signerIdentityVerification.update({
      where: { id: row.id, tenantId: row.tenantId },
      data: {
        status,
        decisionCode: r.code,
        reason: r.reason ? r.reason.slice(0, 500) : null,
        ...(tries ? { tries } : {}),
        ...(terminal ? { decidedAt: new Date() } : {}),
        ...(stored ? { resultObjectKey: stored.objectKey, resultEnc: stored.enc as object, resultSha256: stored.sha256 } : {}),
      },
    });
    if (terminal) {
      await this.audit(updated, status === 'APPROVED' ? 'IDENTITY_VERIFIED' : 'IDENTITY_VERIFICATION_FAILED', {
        status,
        decisionCode: r.code,
        resultSha256: stored?.sha256 ?? null,
      });
    }
    return updated;
  }

  /**
   * Webhook de decisión de Veriff (ya verificado con HMAC por el cliente). Se busca la fila por el id de sesión sin
   * tenant (el webhook no lo trae) y se aplica dentro del tenant de la fila. Devuelve si la sesión era nuestra.
   */
  async handleVeriffWebhook(raw: Buffer, headers: { authClient?: string; signature?: string }): Promise<'applied' | 'unknown' | 'rejected'> {
    const d = this.veriff.verifyWebhook(raw, headers);
    if (!d) return 'rejected';
    const row = await runAsSystem('Webhook de Veriff firmado: localizar la verificación por id de sesión', () =>
      this.prisma.signerIdentityVerification.findUnique({ where: { provider_providerRef: { provider: 'VERIFF', providerRef: d.sessionId } } }),
    );
    if (!row) return 'unknown';
    await runWithTenant(row.tenantId, () => this.applyVeriff(row, d));
    return 'applied';
  }

  /** Candado de `sign()`: el firmante debe tener una verificación APPROVED de ese proveedor en la solicitud. */
  async assertApproved(
    db: Pick<Prisma.TransactionClient, 'signerIdentityVerification'>,
    p: { tenantId: string; signatureRequestId: string; signerId: string; provider: IdentityProvider },
  ) {
    const count = await db.signerIdentityVerification.count({
      where: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId, provider: p.provider, status: 'APPROVED' },
    });
    if (count < 1) {
      throw new ConflictException({
        error: p.provider === 'VERIFF' ? 'LIVENESS_REQUIRED' : 'INE_VALIDATION_REQUIRED',
        message: p.provider === 'VERIFF' ? 'Esta firma exige la prueba de vida antes de firmar' : 'Esta firma exige validar tu INE antes de firmar',
      });
    }
  }

  private audit(row: SignerIdentityVerification, action: string, payload: Record<string, unknown>) {
    return this.collab.audit({
      signatureRequestId: row.signatureRequestId,
      actorId: row.signerId,
      action,
      payload: { provider: row.provider, verificationId: row.id, providerRef: row.providerRef, tries: row.tries, ...payload },
      tenantId: row.tenantId,
    });
  }
}

/**
 * Constancia neutra que se sube a Verificamex en lugar del documento real: solo una referencia opaca y el SHA-256 del
 * documento. Sin marca, sin nombre de empresa, sin dominio ni metadatos de productor.
 */
export async function constanciaPdf(publicRef: string, documentHash: string): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setProducer('');
  pdf.setCreator('');
  const page = pdf.addPage([612, 396]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const lines = ['Validacion de identidad', '', `Referencia: ${publicRef}`, 'SHA-256 del documento:', documentHash];
  lines.forEach((t, i) => page.drawText(t, { x: 48, y: 330 - i * 22, size: i === 0 ? 16 : 10, font }));
  return Buffer.from(await pdf.save());
}
