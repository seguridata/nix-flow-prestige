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
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { CollaborationService } from '../../collaboration/collaboration.service';
import { sniffContent } from '../../attachments/content-sniff';
import { runAsSystem } from '../../prisma/tenant-guard';
import { runWithTenant } from '../../prisma/rls';
import { VeriffClient, type VeriffDecision } from './veriff.client';
import { VerificamexClient } from './verificamex.client';
import { relayProblem } from './outbound';
import type { EncMeta } from '../../storage/object-crypto';

/** Foto de la INE o selfie guardada cifrada para la evidencia de la firma biométrica. */
export interface IdvMediaRef {
  role: 'ine-frente' | 'ine-reverso' | 'selfie';
  objectKey: string;
  enc: unknown;
  sha256: string;
  mime: string;
}

/** Verificación APROBADA con su resultado descifrado (lo usa la firma biométrica para su evidencia). */
export interface ApprovedIdv {
  row: SignerIdentityVerification;
  /** `{ provider, providerRef, status, result }` tal como se guardó cifrado. */
  result: Record<string, unknown> | null;
}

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
  /** Enlace alojado de Veriff en modo `hosted`: abrir en pestaña nueva, sin Referer. */
  url: string | null;
  /** Faltan las fotos tomadas en nuestra pantalla: la INE y la selfie (Verificamex) o la cara (Veriff en modo `api`). */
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

/** Intentos de validación de INE por firmante y solicitud (cada uno cuesta tokens de Verificamex). */
export const INE_MAX_TRIES = 3;

/** Veredicto de Verificamex: aprobada, o a repetir (fotos) mientras queden intentos. */
export function mapIneResult(approved: boolean, tries: number): IdvStatus {
  if (approved) return 'APPROVED';
  return tries >= INE_MAX_TRIES ? 'DECLINED' : 'RESUBMIT';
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
 *  - `requireIneValidation` → VERIFICAMEX: validación de la INE (lectura, comparación facial, lista nominal, RENAPO).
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

  /**
   * La firma biométrica siempre valida la INE con comparación facial (Verificamex). La prueba de vida (Veriff) se suma
   * cuando Veriff está configurado, salvo `BIOMETRIC_LIVENESS=off` (p. ej. mientras Veriff no habilite Liveness).
   */
  biometricLivenessRequired(): boolean {
    if ((process.env.BIOMETRIC_LIVENESS ?? '').trim().toLowerCase() === 'off') return false;
    return this.availability().VERIFF.configured;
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
    const capturesHere = provider === 'VERIFICAMEX' || this.veriff.mode === 'api';
    return {
      provider,
      status,
      url: status && OPEN_STATUSES.includes(status) ? url : null,
      needsCapture: capturesHere && status === 'CREATED',
      reason: row?.reason ?? null,
      tries: row?.tries ?? 0,
      // Un enlace alojado perdido (pestaña cerrada) se recupera iniciando de nuevo.
      canRetry: !status || ['RESUBMIT', 'EXPIRED', 'ERROR'].includes(status) || (status === 'CREATED' && !capturesHere),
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
    // Verificamex responde en la misma llamada: no hay nada pendiente que consultar.
    if (row && row.provider === 'VERIFF' && OPEN_STATUSES.includes(row.status) && this.availability()[p.provider].configured) {
      const fresh = Date.now() - row.updatedAt.getTime() < REFRESH_EVERY_MS;
      // Una sesión de Veriff sin enviar no tiene decisión que consultar.
      if (row.status !== 'CREATED' && !fresh) {
        try {
          row = await this.refresh(row);
        } catch (e) {
          this.log.warn(`No se pudo consultar ${row.provider} (${row.id}): ${(e as Error).message}`);
        }
      }
    }
    return this.view(p.provider, row);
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

    // VERIFICAMEX: se abre el intento y el firmante toma las fotos en nuestra pantalla (ver submitIneCapture).
    if (row && row.status === 'CREATED') return current;
    if (row && row.status === 'ERROR') {
      const reopened = await this.prisma.signerIdentityVerification.update({ where: { id: row.id, tenantId: p.tenantId }, data: { status: 'CREATED', reason: null } });
      return this.view('VERIFICAMEX', reopened);
    }
    if (row && (row.status === 'DECLINED' || row.tries >= INE_MAX_TRIES)) {
      throw new ConflictException({ error: 'INE_TRIES_EXHAUSTED', message: 'Se agotaron los intentos para validar la INE. Avisa al remitente.' });
    }
    const publicRef = randomBytes(16).toString('hex');
    const created = await this.prisma.signerIdentityVerification.create({
      data: {
        tenantId: p.tenantId,
        signatureRequestId: p.signatureRequestId,
        signerId: p.signerId,
        provider: 'VERIFICAMEX',
        // El uuid de Verificamex llega con el resultado; mientras, una referencia propia (única).
        providerRef: `pendiente-${publicRef}`,
        publicRef,
        status: 'CREATED',
        tries: (row?.tries ?? 0) + 1,
      },
    });
    await this.audit(created, 'IDENTITY_VERIFICATION_STARTED', {});
    return this.view('VERIFICAMEX', created);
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

  /**
   * Verificamex: frente y reverso de la INE y una selfie tomados en nuestra pantalla. Una sola llamada valida todo
   * (OCR, comparación facial, Lista Nominal, RENAPO) y deja el veredicto. Las fotos no se guardan aquí: solo su SHA-256
   * en la bitácora; la respuesta y el certificado PDF de Verificamex van cifrados a la evidencia.
   */
  async submitIneCapture(p: {
    tenantId: string;
    signatureRequestId: string;
    signerId: string;
    front?: Buffer;
    back?: Buffer;
    selfie?: Buffer;
  }): Promise<IdvView> {
    this.requireUsable('VERIFICAMEX');
    const front = { bytes: p.front as Buffer, mime: this.checkImage(p.front, 'frente de la INE') };
    const back = { bytes: p.back as Buffer, mime: this.checkImage(p.back, 'reverso de la INE') };
    const selfie = { bytes: p.selfie as Buffer, mime: this.checkImage(p.selfie, 'selfie') };
    const row = await this.latest(p.tenantId, p.signatureRequestId, p.signerId, 'VERIFICAMEX');
    if (!row || row.status !== 'CREATED') {
      throw new ConflictException({ error: 'IDV_NO_OPEN_SESSION', message: 'No hay una validación de INE abierta; iníciala de nuevo' });
    }
    // Se marca enviada antes de llamar: un doble clic no paga dos validaciones.
    const claimed = await this.prisma.signerIdentityVerification.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: 'CREATED' },
      data: { status: 'SUBMITTED' },
    });
    if (claimed.count !== 1) throw new ConflictException({ error: 'IDV_IN_PROGRESS', message: 'La validación de INE ya se está procesando' });
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    let submitted = { ...row, status: 'SUBMITTED' };
    await this.audit(submitted, 'IDENTITY_VERIFICATION_SUBMITTED', {
      ineFrontSha256: sha(front.bytes),
      ineBackSha256: sha(back.bytes),
      selfieSha256: sha(selfie.bytes),
    });
    // La INE y la selfie se guardan CIFRADAS para la evidencia de la firma biométrica (nunca en columnas).
    const media: IdvMediaRef[] = [];
    for (const [role, img] of [
      ['ine-frente', front],
      ['ine-reverso', back],
      ['selfie', selfie],
    ] as const) {
      const put = await this.storage.putObject({
        prefix: `evidence/${p.tenantId}/idv`,
        filename: `${p.signatureRequestId}-${row.id}-${role}.${img.mime === 'image/png' ? 'png' : img.mime === 'image/webp' ? 'webp' : 'jpg'}`,
        bytes: img.bytes,
        contentType: img.mime,
        tenantId: p.tenantId,
      });
      media.push({ role, objectKey: put.objectKey, enc: put.enc, sha256: put.sha256, mime: img.mime });
    }
    let result;
    try {
      result = await this.verificamex.validateIne({ front, back, selfie });
    } catch (e) {
      // Sin veredicto (red, token, fotos rechazadas por formato): el intento queda en error y se puede repetir.
      // No cuenta como intento: no hubo veredicto de Verificamex.
      const failed = await this.apply(submitted, 'ERROR', {
        code: 'ERROR',
        reason: (e as Error).message,
        raw: { error: (e as Error).message },
      });
      return this.view('VERIFICAMEX', failed);
    }
    submitted = await this.prisma.signerIdentityVerification.update({
      where: { id: row.id, tenantId: p.tenantId },
      data: { providerRef: result.uuid },
    });
    const status = mapIneResult(result.approved, row.tries);
    const reason = result.approved
      ? null
      : [result.message, result.failed.length ? `No pasó: ${result.failed.join(', ')}` : null].filter(Boolean).join('. ') || 'Verificamex no validó la INE';
    const updated = await this.apply(submitted, status, {
      code: result.approved ? 'APPROVED' : 'REJECTED',
      reason,
      raw: {
        validation: result.raw,
        certificatePdfBase64: result.certificate ? result.certificate.toString('base64') : null,
        certificateSha256: result.certificate ? sha(result.certificate) : null,
        media,
      },
    });
    return this.view('VERIFICAMEX', updated);
  }

  /** Pregunta a Veriff y aplica lo que responda. */
  private async refresh(row: SignerIdentityVerification): Promise<SignerIdentityVerification> {
    const d = await this.veriff.decision(row.providerRef);
    return d ? this.applyVeriff(row, d) : row;
  }

  private async applyVeriff(row: SignerIdentityVerification, d: VeriffDecision) {
    const status = mapVeriffStatus(d.status);
    if (!status) return row;
    return this.apply(row, status, { code: d.code === null ? null : String(d.code), reason: d.reason, raw: d.raw });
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

  /** La verificación APROBADA del firmante en la solicitud, con su resultado descifrado; `null` si no hay. */
  async approvedEvidence(p: { tenantId: string; signatureRequestId: string; signerId: string; provider: IdentityProvider }): Promise<ApprovedIdv | null> {
    const row = await this.prisma.signerIdentityVerification.findFirst({
      where: { tenantId: p.tenantId, signatureRequestId: p.signatureRequestId, signerId: p.signerId, provider: p.provider, status: 'APPROVED' },
      orderBy: { decidedAt: 'desc' },
    });
    if (!row) return null;
    let result: Record<string, unknown> | null = null;
    if (row.resultObjectKey && row.resultEnc) {
      const bytes = await this.storage.getObject(row.resultObjectKey, row.resultEnc as unknown as EncMeta, p.tenantId);
      result = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    }
    return { row, result };
  }

  /** Bytes de una foto guardada por `submitIneCapture` (para la evidencia biométrica). */
  readMedia(ref: IdvMediaRef, tenantId: string): Promise<Buffer> {
    return this.storage.getObject(ref.objectKey, ref.enc as EncMeta, tenantId);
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
