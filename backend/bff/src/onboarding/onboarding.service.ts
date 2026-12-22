import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma, type OnboardingCase, type OnboardingKind } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { runAsSystem } from '../prisma/tenant-guard';
import { STABLE_ORDER, finishPage, mapPage, pageArgs, prismaPage, type PageQueryDto } from '../common/pagination';
import { CollaborationService } from '../collaboration/collaboration.service';
import { SigningRouter } from '../signing/signing.router';
import { StorageService, assertTenantKey } from '../storage/storage.service';
import type { EncMeta } from '../storage/object-crypto';
import { WebhooksService } from '../webhooks/webhooks.service';
import { cloudEvent, EVENT_TYPES } from '../webhooks/cloud-events';
import { baseSignerId, decideEnableMode, uniqueSignerId } from './enable-policy';
import { BIOMETRIC_CONSENT_TEXT, BIOMETRIC_CONSENT_VERSION, biometricConsentHash } from './biometric-consent';
import { OcrService } from '../identity/ocr.service';
import { IDENTITY_VERIFIER, type IdentityVerifier } from '../identity/identity-verifier';
import { BIOMETRIC_ENGINE, type BiometricEngine, type BiometricResult } from '../identity/biometric-engine';
import { AccountConflictError, KeycloakAdminService } from './keycloak-admin.service';
import { pickUsername, splitNames, type PersonNames } from './username';
import { sniffContent } from '../attachments/content-sniff';
import {
  assertCanReview,
  hasAllEvidence,
  isClosed,
  MIN_REASON,
  openStatus,
  reviewBlock,
  type CorrectionItem,
} from './review-policy';

/** Referencia a un objeto cifrado en storage (lo que se guarda en las columnas Json). */
interface StoredRef {
  key: string;
  sha256: string;
  size: number;
  enc: EncMeta;
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** La captura de INE o de biometría no empieza sin la aceptación escrita del titular. */
export function assertBiometricConsent(row: { biometricConsentAt: Date | null }): void {
  if (!row.biometricConsentAt) {
    throw new BadRequestException(
      'Falta el consentimiento expreso y por escrito del titular para tratar su biometría y su INE (LFPDPPP).',
    );
  }
}

/** Imágenes que puede abrir quien revisa: parte de la URL → columna del alta. */
const EVIDENCE_PARTS = { 'ine-front': 'ineFront', 'ine-back': 'ineBack', selfie: 'selfie' } as const;

interface Actor {
  actorId: string;
  actorName?: string;
  tenantId: string;
}

function requireReason(notes: string | undefined, what: string): string {
  const reason = (notes ?? '').trim();
  if (reason.length < MIN_REASON) {
    throw new BadRequestException(`${what} necesita un motivo de al menos ${MIN_REASON} caracteres`);
  }
  return reason;
}

/** La fila cambió entre que se leyó y se quiso escribir (el `where` lleva su `updatedAt`). */
const isStale = (error: unknown) => (error as { code?: string } | null)?.code === 'P2025';

const staleConflict = () =>
  new ConflictException({
    error: 'ONBOARDING_CHANGED',
    message: 'El alta cambió mientras la revisabas. Vuelve a mirarla antes de decidir.',
  });

/**
 * `ONBOARDING_ALLOW_ENABLED_DELETE=true` (solo ambientes de prueba): un admin puede eliminar altas que ya estuvieron
 * habilitadas. Apagado por defecto: en producción esa alta respalda la evidencia de lo firmado. Se lee en cada llamada.
 */
export const enabledDeleteAllowed = () => process.env.ONBOARDING_ALLOW_ENABLED_DELETE === 'true';

/** Nombre y apellidos para la cuenta a partir del nombre completo (convención mexicana: los dos últimos son apellidos). */
function accountNames(fullName: string): { firstName: string; lastName: string } {
  const tokens = fullName.trim().split(/\s+/).filter(Boolean);
  const cut = tokens.length <= 2 ? 1 : tokens.length - 2;
  return { firstName: tokens.slice(0, cut).join(' '), lastName: tokens.slice(cut).join(' ') };
}

/** Oculta las referencias de storage y el id de la cuenta, y expone banderas `has*`. */
function publicView(row: OnboardingCase, viewerId?: string) {
  const { ineFront, ineBack, selfie, accountId: _accountId, ...rest } = row;
  return {
    ...rest,
    hasIneFront: ineFront != null,
    hasIneBack: ineBack != null,
    hasSelfie: selfie != null,
    /** El servidor está en modo de prueba: un admin puede eliminar esta alta aunque se haya habilitado. */
    enabledDeleteAllowed: enabledDeleteAllowed(),
    /** Por qué quien consulta no puede decidir sobre esta alta (la pidió o es la suya); null si sí puede. */
    ...(viewerId ? { reviewBlock: reviewBlock(row, viewerId) } : {}),
  };
}

@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collab: CollaborationService,
    private readonly signing: SigningRouter,
    private readonly storage: StorageService,
    private readonly webhooks: WebhooksService,
    private readonly ocr: OcrService,
    @Inject(IDENTITY_VERIFIER) private readonly identity: IdentityVerifier,
    @Inject(BIOMETRIC_ENGINE) private readonly biometrics: BiometricEngine,
    @Optional() private readonly accounts?: KeycloakAdminService,
  ) {}

  private readonly log = new Logger(OnboardingService.name);

  /**
   * Usuario de acceso de la persona dada de alta. Es único contra otras altas y contra Keycloak; si
   * la creación de cuentas está configurada también crea la cuenta (contraseña temporal) y devuelve
   * su id. Sin configurar, solo reserva el nombre de usuario.
   */
  private async provisionAccount(
    body: PersonNames & { tenantId: string; email: string },
  ): Promise<{ username: string; accountId: string | null }> {
    const lost = new Set<string>(); // perdió la carrera en Keycloak entre la consulta y el alta
    const isTaken = async (username: string): Promise<boolean> => {
      if (lost.has(username)) return true;
      // El usuario es único en todo el realm de Keycloak, no por tenant: la consulta es global a propósito.
      const inOnboarding = await runAsSystem('Onboarding: el usuario de acceso es único en todo el realm', () =>
        this.prisma.onboardingCase.count({ where: { username: { equals: username, mode: 'insensitive' } } }),
      );
      if (inOnboarding > 0) return true;
      return this.accounts?.enabled ? this.accounts.usernameExists(username) : false;
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const username = await pickUsername(body, isTaken);
      if (!this.accounts?.enabled) return { username, accountId: null };
      const { given, surnames } = splitNames(body);
      const display = {
        firstName: (body.givenNames?.trim() || body.fullName.trim().split(/\s+/).slice(0, Math.max(given.length, 1)).join(' ')),
        lastName: [body.lastName, body.secondLastName].filter(Boolean).join(' ').trim() || surnames.join(' '),
      };
      try {
        const { id } = await this.accounts.createUser({
          username,
          email: body.email,
          firstName: display.firstName,
          lastName: display.lastName,
          tenant: body.tenantId,
        });
        return { username, accountId: id };
      } catch (error) {
        if (error instanceof AccountConflictError && error.field === 'username') {
          lost.add(username);
          continue;
        }
        if (error instanceof AccountConflictError) {
          throw new ConflictException({ error: 'ACCOUNT_EMAIL_EXISTS', message: 'Ya existe una cuenta con ese correo' });
        }
        throw error;
      }
    }
    throw new ConflictException({ error: 'USERNAME_UNAVAILABLE', message: 'No se pudo reservar un usuario para este nombre' });
  }

  async list(tenantId: string, page?: PageQueryDto, viewerId?: string) {
    const args = pageArgs(page);
    const rows = await this.prisma.onboardingCase.findMany({
      where: { tenantId },
      orderBy: STABLE_ORDER,
      ...prismaPage(args),
    });
    return mapPage(finishPage(rows, args), (row) => publicView(row, viewerId));
  }

  async get(id: string, tenantId: string, viewerId?: string) {
    return publicView(await this.load(id, tenantId), viewerId);
  }

  consentNotice() {
    return { version: BIOMETRIC_CONSENT_VERSION, text: BIOMETRIC_CONSENT_TEXT };
  }

  async create(body: {
    tenantId: string;
    kind?: OnboardingKind;
    fullName: string;
    givenNames?: string;
    lastName?: string;
    secondLastName?: string;
    email: string;
    curp?: string;
    rfc?: string;
    requestedBy: string;
    requestedByName?: string;
    biometricConsent: boolean;
    ip?: string;
    userAgent?: string;
  }) {
    if (!body.tenantId) throw new BadRequestException('Falta el tenant del alta');
    if (!body.fullName?.trim() || !body.email?.trim()) {
      throw new BadRequestException('Nombre y correo son obligatorios');
    }
    if (body.biometricConsent !== true) {
      throw new BadRequestException(
        'Se requiere el consentimiento expreso y por escrito del titular para tratar datos biométricos (LFPDPPP).',
      );
    }
    const now = new Date();
    const email = body.email.trim().toLowerCase();
    const account = await this.provisionAccount({ ...body, email });
    let created: OnboardingCase;
    try {
      created = await this.createCase(body, email, account, now);
    } catch (error) {
      // El alta no se guardó: la cuenta recién creada no puede quedar suelta con acceso.
      if (account.accountId) await this.accounts?.deleteUser(account.accountId).catch(() => undefined);
      throw error;
    }
    if (account.accountId) {
      await this.collab.audit({
        onboardingId: created.id,
        actorId: body.requestedBy,
        actorName: body.requestedByName,
        action: 'ACCOUNT_CREATED',
        payload: { username: account.username, passwordTemporary: true },
      });
    }
    await this.collab.audit({
      onboardingId: created.id,
      actorId: body.requestedBy,
      actorName: body.requestedByName,
      action: 'BIOMETRIC_CONSENT_ACCEPTED',
      payload: {
        version: BIOMETRIC_CONSENT_VERSION,
        textHash: biometricConsentHash(),
        text: BIOMETRIC_CONSENT_TEXT,
      },
    });
    await this.collab.audit({
      onboardingId: created.id,
      actorId: body.requestedBy,
      actorName: body.requestedByName,
      action: 'ONBOARDING_CREATED',
      payload: { kind: created.kind, email: created.email, username: account.username },
    });
    return publicView(created, body.requestedBy);
  }

  private createCase(
    body: Parameters<OnboardingService['create']>[0],
    email: string,
    account: { username: string; accountId: string | null },
    now: Date,
  ) {
    return this.prisma.onboardingCase.create({
      data: {
        tenantId: body.tenantId,
        kind: body.kind ?? 'EMPLEADO',
        status: 'DATOS',
        fullName: body.fullName.trim(),
        email,
        username: account.username,
        accountId: account.accountId,
        curp: body.curp?.trim().toUpperCase(),
        rfc: body.rfc?.trim().toUpperCase(),
        requestedBy: body.requestedBy,
        requestedByName: body.requestedByName,
        biometricConsentAt: now,
        biometricConsentVersion: BIOMETRIC_CONSENT_VERSION,
        biometricConsentTextHash: biometricConsentHash(),
        biometricConsentIp: body.ip,
        biometricConsentUserAgent: body.userAgent,
        biometricConsentActorId: body.requestedBy,
      },
    });
  }

  /**
   * Altas anteriores a este requisito: el titular acepta en el expediente
   * antes de que se permita la INE o la cámara. La primera aceptación no se
   * reescribe.
   */
  async recordBiometricConsent(
    id: string,
    body: { tenantId: string; actorId: string; actorName?: string; ip?: string; userAgent?: string },
  ) {
    const current = await this.load(id, body.tenantId);
    if (current.biometricConsentAt) return publicView(current, body.actorId);
    const updated = await this.prisma.onboardingCase.update({
      where: { id, tenantId: body.tenantId },
      data: {
        biometricConsentAt: new Date(),
        biometricConsentVersion: BIOMETRIC_CONSENT_VERSION,
        biometricConsentTextHash: biometricConsentHash(),
        biometricConsentIp: body.ip,
        biometricConsentUserAgent: body.userAgent,
        biometricConsentActorId: body.actorId,
      },
    });
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'BIOMETRIC_CONSENT_ACCEPTED',
      payload: {
        version: BIOMETRIC_CONSENT_VERSION,
        textHash: biometricConsentHash(),
        text: BIOMETRIC_CONSENT_TEXT,
      },
    });
    return publicView(updated, body.actorId);
  }

  private async load(id: string, tenantId: string) {
    const found = await this.prisma.onboardingCase.findFirst({ where: { id, tenantId } });
    if (!found) throw new NotFoundException(`Onboarding ${id} no encontrado`);
    return found;
  }

  private async store(prefix: string, filename: string, bytes: Buffer, contentType: string, tenantId: string): Promise<StoredRef> {
    const s = await this.storage.putObject({ prefix, filename, bytes, contentType, tenantId });
    return { key: s.objectKey, sha256: s.sha256, size: s.sizeBytes, enc: s.enc };
  }

  /**
   * `ref.key` se guarda COMPLETA en la fila (también las claves antiguas
   * `onboarding/ine/...`), así que la lectura no depende del formato nuevo;
   * `assertTenantKey` acepta ambos y rechaza claves de otro tenant.
   */
  private readRef(ref: StoredRef, tenantId: string): Promise<Buffer> {
    assertTenantKey(tenantId, ref.key);
    return this.storage.getObject(ref.key, ref.enc, tenantId);
  }

  /**
   * Escribe sobre un alta abierta sin pisar lo que otra persona haya hecho mientras tanto (dos capturas a la vez, o una
   * decisión de la mesa): si la fila cambió, se vuelve a leer y se recalcula. Un alta ya decidida no se reabre.
   */
  private async patchOpen(
    current: OnboardingCase,
    build: (row: OnboardingCase) => Promise<Prisma.OnboardingCaseUpdateInput>,
  ): Promise<{ before: OnboardingCase; updated: OnboardingCase }> {
    let row = current;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (isClosed(row.status)) throw new BadRequestException('Este alta ya está cerrada');
      const data = await build(row);
      try {
        const updated = await this.prisma.onboardingCase.update({
          where: { id: row.id, tenantId: row.tenantId, updatedAt: row.updatedAt },
          data,
        });
        return { before: row, updated };
      } catch (error) {
        if (!isStale(error)) throw error;
        row = await this.load(row.id, row.tenantId);
      }
    }
    throw staleConflict();
  }

  /** Estado que le toca al alta con `patch` aplicado; al entrar a revisión se anota desde cuándo espera. */
  private progress(row: OnboardingCase, patch: Partial<Record<'ineFront' | 'ineBack' | 'selfie', unknown>>, corrected: CorrectionItem[]) {
    const correctionItems = (row.correctionItems ?? []).filter((i) => !corrected.includes(i as CorrectionItem));
    const status = openStatus({ ...row, ...patch, correctionItems });
    return {
      status,
      correctionItems,
      ...(status === 'EN_REVISION' && row.status !== 'EN_REVISION' ? { submittedAt: new Date() } : {}),
    };
  }

  private async notifyInReview(before: OnboardingCase, after: OnboardingCase): Promise<void> {
    if (after.status !== 'EN_REVISION' || before.status === 'EN_REVISION') return;
    await this.collab.notify(
      before.requestedBy,
      'Alta en revisión',
      `${after.fullName} ya tiene INE y prueba de vida. Falta que otra persona la revise en la mesa de control.`,
      `/onboarding/${before.id}`,
      before.tenantId,
    );
  }

  /** M16 — puerto BiometricEngine (noop|local face-api|remote). Nunca lanza: si falla, decide una persona. */
  private async analyzeFace(id: string, selfie: Buffer, inePortrait: Buffer | undefined): Promise<BiometricResult> {
    try {
      return await this.biometrics.analyze({ onboardingId: id, selfie, inePortrait });
    } catch (error) {
      return {
        engine: this.biometrics.kind,
        livenessOk: false,
        livenessScore: null,
        faceMatchOk: false,
        faceMatchScore: null,
        sessionId: null,
        reasons: [(error as Error).message],
      };
    }
  }

  async attachIne(
    id: string,
    body: { front?: Buffer; back?: Buffer; actorId: string; actorName?: string; tenantId: string },
  ) {
    const current = await this.load(id, body.tenantId);
    assertBiometricConsent(current);
    if (isClosed(current.status)) throw new BadRequestException('Este alta ya está cerrada');
    if (!body.front?.length && !body.back?.length) {
      throw new BadRequestException('Adjunta el frente o el reverso de la INE');
    }

    const newFront = body.front?.length
      ? await this.store(`onboarding/${body.tenantId}/ine`, `${id}-frente.jpg`, body.front, 'image/jpeg', body.tenantId)
      : null;
    const newBack = body.back?.length
      ? await this.store(`onboarding/${body.tenantId}/ine`, `${id}-reverso.jpg`, body.back, 'image/jpeg', body.tenantId)
      : null;

    let ineOcr: unknown = null;
    let result: Awaited<ReturnType<OnboardingService['patchOpen']>>;
    try {
      result = await this.patchOpen(current, async (row) => {
        const ineFront = newFront ?? (row.ineFront as unknown as StoredRef | null);
        const ineBack = newBack ?? (row.ineBack as unknown as StoredRef | null);
        // ineHash: SHA-256 del conjunto ordenado de hashes de frente+reverso presentes.
        const parts = [ineFront?.sha256, ineBack?.sha256].filter(Boolean) as string[];

        // M16 — OCR/MRZ real cuando ya hay frente y reverso.
        ineOcr = row.ineOcr;
        if (ineFront && ineBack) {
          try {
            const front = newFront ? body.front! : await this.readRef(ineFront, body.tenantId);
            const back = newBack ? body.back! : await this.readRef(ineBack, body.tenantId);
            ineOcr = await this.ocr.recognizeIne({ front, back });
          } catch (error) {
            ineOcr = { engine: 'tesseract.js', error: (error as Error).message };
          }
        }

        // Con otro retrato, la comparación facial anterior ya no dice nada: se repite con la selfie guardada.
        let face: Prisma.OnboardingCaseUpdateInput = {};
        if (newFront && row.selfie) {
          const selfie = await this.readRef(row.selfie as unknown as StoredRef, body.tenantId).catch(() => null);
          const bio = selfie ? await this.analyzeFace(id, selfie, body.front) : null;
          face = {
            faceMatchOk: bio?.faceMatchOk ?? false,
            faceMatchScore: bio?.faceMatchScore ?? null,
            ...(bio ? { livenessOk: bio.livenessOk, livenessScore: bio.livenessScore, biometricEngine: bio.engine, biometricSessionId: bio.sessionId } : {}),
          };
        }

        return {
          ineFront: ineFront as unknown as object,
          ineBack: ineBack as unknown as object,
          ineHash: sha256(Buffer.from(parts.join(':'))),
          ineOcr: ineOcr as object,
          // La verificación era de la imagen anterior.
          ineVerified: false,
          ineCheck: Prisma.DbNull,
          ...face,
          ...this.progress(row, { ineFront, ineBack }, [...(newFront ? (['INE_FRENTE'] as const) : []), ...(newBack ? (['INE_REVERSO'] as const) : [])]),
        };
      });
    } catch (error) {
      // El alta no guardó estas imágenes: no se quedan sueltas en el almacenamiento.
      await this.discard(newFront, body.tenantId);
      await this.discard(newBack, body.tenantId);
      throw error;
    }
    const { before, updated } = result;
    // La imagen reemplazada no se conserva: biometría e identificación solo las necesarias (LFPDPPP).
    if (newFront) await this.discard(before.ineFront, body.tenantId, newFront.key);
    if (newBack) await this.discard(before.ineBack, body.tenantId, newBack.key);
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'INE_CAPTURED',
      payload: {
        ineHash: updated.ineHash,
        hasFront: Boolean(updated.ineFront),
        hasBack: Boolean(updated.ineBack),
        verificationReset: before.ineVerified,
        // Sin PII: sólo los NOMBRES de los campos que el OCR extrajo, nunca sus valores
        // (CURP, clave de elector, etc.).
        ocrFieldNames: Object.keys(
          ((ineOcr as { fields?: Record<string, unknown> } | null)?.fields ?? {}) as Record<string, unknown>,
        ),
      },
    });
    await this.notifyInReview(before, updated);
    return publicView(updated, body.actorId);
  }

  async captureLiveness(
    id: string,
    body: { selfie: Buffer; actorId: string; actorName?: string; tenantId: string },
  ) {
    const current = await this.load(id, body.tenantId);
    assertBiometricConsent(current);
    if (isClosed(current.status)) throw new BadRequestException('Este alta ya está cerrada');
    if (!body.selfie?.length) throw new BadRequestException('Se requiere una captura de prueba de vida');
    if (body.selfie.length < 2_000) throw new BadRequestException('La captura es demasiado pequeña');

    const selfie = await this.store(`onboarding/${body.tenantId}/selfie`, `${id}-selfie.jpg`, body.selfie, 'image/jpeg', body.tenantId);
    const livenessHash = selfie.sha256;

    let bio!: BiometricResult;
    let result: Awaited<ReturnType<OnboardingService['patchOpen']>>;
    try {
      result = await this.patchOpen(current, async (row) => {
        const inePortrait = row.ineFront
          ? await this.readRef(row.ineFront as unknown as StoredRef, body.tenantId).catch(() => undefined)
          : undefined;
        bio = await this.analyzeFace(id, body.selfie, inePortrait);
        return {
          selfie: selfie as unknown as object,
          livenessHash,
          livenessScore: bio.livenessScore,
          livenessOk: bio.livenessOk,
          faceMatchOk: bio.faceMatchOk,
          faceMatchScore: bio.faceMatchScore,
          biometricEngine: bio.engine,
          biometricSessionId: bio.sessionId,
          ...this.progress(row, { selfie }, ['SELFIE']),
        };
      });
    } catch (error) {
      await this.discard(selfie, body.tenantId);
      throw error;
    }
    const { before, updated } = result;
    await this.discard(before.selfie, body.tenantId, selfie.key);
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'LIVENESS_CAPTURED',
      payload: {
        livenessHash,
        engine: bio.engine,
        livenessOk: bio.livenessOk,
        faceMatchOk: bio.faceMatchOk,
        faceMatchScore: bio.faceMatchScore,
        reasons: bio.reasons,
      },
    });
    await this.notifyInReview(before, updated);
    return publicView(updated, body.actorId);
  }

  /** M16 — verificación asistida: OCR + puerto IdentityVerifier (heuristic|renapo). Informa; no decide el alta. */
  private async checkIdentity(row: OnboardingCase): Promise<{ ok?: boolean }> {
    try {
      return await this.identity.verify({
        declaredCurp: row.curp,
        declaredName: row.fullName,
        ocr: (row.ineOcr as never) ?? null,
      });
    } catch (error) {
      return { kind: 'error', ok: false, reasons: [(error as Error).message] } as { ok?: boolean };
    }
  }

  /** Lectura para decidir: solo un alta sin decisión, de otra persona, y tal como quien revisa la tenía en pantalla. */
  private async loadForDecision(id: string, body: Actor & { seenUpdatedAt?: string }): Promise<OnboardingCase> {
    const current = await this.load(id, body.tenantId);
    if (body.seenUpdatedAt && new Date(body.seenUpdatedAt).getTime() !== current.updatedAt.getTime()) throw staleConflict();
    return current;
  }

  /** Guarda la decisión solo si nadie tocó el alta desde que se leyó. */
  private async decide(current: OnboardingCase, body: Actor, reason: string | null, data: Prisma.OnboardingCaseUpdateInput) {
    try {
      return await this.prisma.onboardingCase.update({
        where: { id: current.id, tenantId: current.tenantId, updatedAt: current.updatedAt },
        data: {
          ...data,
          reviewReason: reason,
          reviewedBy: body.actorId,
          reviewedByName: body.actorName ?? null,
          reviewedAt: new Date(),
        },
      });
    } catch (error) {
      if (isStale(error)) throw staleConflict();
      throw error;
    }
  }

  /** El motivo le llega a quien pidió el alta; a la persona dada de alta no se le avisa nada automáticamente. */
  private async notifyRequester(row: OnboardingCase, actorId: string, title: string, text: string): Promise<void> {
    if (row.requestedBy === actorId) return;
    await this.collab.notify(row.requestedBy, title, text, `/onboarding/${row.id}`, row.tenantId);
  }

  async verifyIne(id: string, body: Actor & { notes?: string; approve?: boolean }) {
    const current = await this.load(id, body.tenantId);
    assertBiometricConsent(current);
    if (isClosed(current.status)) throw new BadRequestException('Este alta ya está cerrada');
    if (!current.ineFront || !current.ineBack) {
      throw new BadRequestException('Faltan frente y reverso de la INE');
    }

    // `manual` (por defecto): RH confirma; `body.approve === false` NO verifica.
    // Con IDENTITY_AUTOVERIFY=true se verifica solo si el puerto dice `ok`. En ningún caso aprueba el alta.
    const auto = process.env.IDENTITY_AUTOVERIFY === 'true';
    if (!auto) assertCanReview(current, body.actorId);
    const check = await this.checkIdentity(current);
    const verified = body.approve === false ? false : auto ? Boolean(check.ok) : true;

    const { updated } = await this.patchOpen(current, async (row) => {
      // Si la INE cambió mientras tanto, esta verificación es de otra imagen.
      if (row.ineHash !== current.ineHash) throw staleConflict();
      return { ineVerified: verified, ineCheck: check as object, notes: body.notes ?? row.notes };
    });
    await this.collab.audit({
      onboardingId: id,
      actorId: auto ? 'system' : body.actorId,
      actorName: body.actorName,
      action: verified ? 'INE_VERIFIED' : 'INE_CHECK_FAILED',
      payload: { auto, check: check as object },
    });
    return publicView(updated, body.actorId);
  }

  /** Aprobar el alta. Siempre la decide una persona distinta de quien la pidió; ningún motor llega aquí por su cuenta. */
  async enable(
    id: string,
    body: Actor & { override?: boolean; notes?: string; ineReviewed?: boolean; seenUpdatedAt?: string },
  ) {
    const current = await this.loadForDecision(id, body);
    assertBiometricConsent(current);
    if (isClosed(current.status)) throw new BadRequestException('Este alta ya está cerrada');
    assertCanReview(current, body.actorId);
    if (current.correctionItems?.length) {
      throw new BadRequestException('Esta alta tiene una corrección pendiente');
    }
    if (!current.ineFront || !current.ineBack) throw new BadRequestException('Faltan frente y reverso de la INE');
    if (!current.ineVerified && body.ineReviewed !== true) {
      throw new BadRequestException('RH debe verificar la INE antes de habilitar la firma');
    }
    if (!current.selfie) {
      throw new BadRequestException('Falta la prueba de vida');
    }
    // No se marca livenessOk por decreto: el modo de revisión queda explícito y auditado.
    const reviewMode = decideEnableMode(current, { override: body.override, notes: body.notes });
    const check = current.ineVerified ? null : await this.checkIdentity(current);
    const signerId = await uniqueSignerId(
      baseSignerId(current.email, current.id),
      current.email,
      current.id,
      async (candidate, email) =>
        (await this.prisma.onboardingCase.count({
          where: {
            tenantId: current.tenantId,
            enabledSignerId: candidate,
            status: 'HABILITADO',
            NOT: { email: { equals: email, mode: 'insensitive' } },
          },
        })) > 0,
    );
    const reason = body.notes?.trim() || null;
    const updated = await this.decide(current, body, reason, {
      status: 'HABILITADO',
      enabledSignerId: signerId,
      ...(check ? { ineVerified: true, ineCheck: check as object } : {}),
    });
    if (check) {
      await this.collab.audit({
        onboardingId: id,
        actorId: body.actorId,
        actorName: body.actorName,
        action: 'INE_VERIFIED',
        payload: { auto: false, check: check as object },
      });
    }
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'SIGNER_ENABLED',
      payload: {
        enabledSignerId: signerId,
        reviewMode,
        engine: current.biometricEngine ?? 'noop',
        livenessOk: current.livenessOk,
        faceMatchOk: current.faceMatchOk,
        ...(reason ? { notes: reason.slice(0, 500) } : {}),
        ...(reviewMode === 'manual-override' ? { overrideNotes: (reason ?? '').slice(0, 500) } : {}),
      },
    });
    await this.collab.notify(
      signerId,
      'Identidad habilitada',
      'Ya puedes firmar documentos en Prestige.',
      '/inbox',
      current.tenantId,
    );
    await this.notifyRequester(current, body.actorId, 'Alta aprobada', `El alta de ${current.fullName} quedó aprobada.`);
    await this.webhooks
      .emit(
        cloudEvent({
          type: EVENT_TYPES.onboardingEnabled,
          tenantId: updated.tenantId,
          subject: updated.id,
          data: {
            onboardingId: updated.id,
            enabledSignerId: signerId,
            kind: updated.kind,
            email: updated.email,
          },
        }),
      )
      .catch(() => undefined);
    return publicView(updated, body.actorId);
  }

  /** Mesa de control: el alta regresa con lo que se debe corregir. Al corregir todo vuelve sola a revisión. */
  async requestCorrection(id: string, body: Actor & { items: CorrectionItem[]; notes: string; seenUpdatedAt?: string }) {
    const reason = requireReason(body.notes, 'Pedir una corrección');
    const current = await this.loadForDecision(id, body);
    assertCanReview(current, body.actorId);
    if (current.status !== 'EN_REVISION') throw new BadRequestException('Solo se pide corrección de un alta en revisión');
    const items = [...new Set(body.items)];
    if (items.length === 0) throw new BadRequestException('Indica qué se debe corregir');
    const updated = await this.decide(current, body, reason, { status: 'CORRECCION', correctionItems: items });
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'CORRECTION_REQUESTED',
      payload: { items, notes: reason },
    });
    await this.notifyRequester(current, body.actorId, 'Alta por corregir', `${current.fullName}: ${reason}`);
    return publicView(updated, body.actorId);
  }

  /** Lo pedido ya estaba bien: quien atiende la corrección lo explica y el alta vuelve a revisión sin cambios. */
  async resubmit(id: string, body: Actor & { notes: string }) {
    const reason = requireReason(body.notes, 'Devolver el alta a revisión sin cambios');
    const current = await this.load(id, body.tenantId);
    if (current.status !== 'CORRECCION') throw new BadRequestException('Esta alta no tiene una corrección pendiente');
    if (!hasAllEvidence(current)) throw new BadRequestException('Faltan pruebas para volver a revisión');
    const { before, updated } = await this.patchOpen(current, async (row) => ({
      ...this.progress(row, {}, row.correctionItems as CorrectionItem[]),
    }));
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'CORRECTION_RESUBMITTED',
      payload: { items: before.correctionItems, notes: reason },
    });
    if (before.reviewedBy && before.reviewedBy !== body.actorId) {
      await this.collab.notify(before.reviewedBy, 'Alta de vuelta en revisión', `${before.fullName}: ${reason}`, `/onboarding/${id}`, before.tenantId);
    }
    return publicView(updated, body.actorId);
  }

  async reject(id: string, body: Actor & { notes?: string; seenUpdatedAt?: string }) {
    const current = await this.loadForDecision(id, body);
    if (current.status === 'RECHAZADO') throw new BadRequestException('Esta alta ya está rechazada');
    // Revocar una identidad habilitada solo quita acceso: también puede hacerlo quien pidió el alta.
    const revoking = current.status === 'HABILITADO';
    if (!revoking) assertCanReview(current, body.actorId);
    const reason = requireReason(body.notes, revoking ? 'Revocar la firma' : 'Rechazar un alta');
    const updated = await this.decide(current, body, reason, { status: 'RECHAZADO', correctionItems: [], notes: reason });
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'ONBOARDING_REJECTED',
      // previousStatus HABILITADO = revocación: la persona pierde el acceso y su alta se conserva como evidencia.
      payload: { notes: reason, previousStatus: current.status },
    });
    if (updated.accountId && this.accounts?.enabled) {
      // Un alta rechazada no debe dejar un acceso vivo. Se deshabilita (no se borra) y queda auditado;
      // si Keycloak no responde, el rechazo ya está guardado y se avisa en el log para repetirlo.
      await this.accounts
        .disableUser(updated.accountId)
        .then(() =>
          this.collab.audit({
            onboardingId: id,
            actorId: body.actorId,
            actorName: body.actorName,
            action: 'ACCOUNT_DISABLED',
            payload: { username: updated.username },
          }),
        )
        .catch((error: unknown) =>
          this.log.warn(`Alta ${id} rechazada, pero no se pudo deshabilitar la cuenta ${updated.username}: ${String(error)}`),
        );
    }
    await this.notifyRequester(current, body.actorId, revoking ? 'Firma revocada' : 'Alta rechazada', `${current.fullName}: ${reason}`);
    return publicView(updated, body.actorId);
  }

  /**
   * Imagen de la INE o selfie para quien revisa. La consulta se registra ANTES de entregarla: si la auditoría falla,
   * no se muestra.
   */
  async evidence(id: string, part: string, body: Actor): Promise<{ bytes: Buffer; mime: string }> {
    if (!Object.keys(EVIDENCE_PARTS).includes(part)) throw new NotFoundException('Esa prueba no existe');
    const current = await this.load(id, body.tenantId);
    const ref = current[EVIDENCE_PARTS[part as keyof typeof EVIDENCE_PARTS]] as unknown as StoredRef | null;
    if (!ref) throw new NotFoundException('Esta alta aún no tiene esa imagen');
    const bytes = await this.readRef(ref, body.tenantId);
    // El tipo sale del contenido: las capturas se guardan como JPEG aunque lleguen en PNG o WebP.
    const type = sniffContent(bytes);
    if (!type.ok || type.kind !== 'image') throw new NotFoundException('La imagen guardada no se puede mostrar');
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'EVIDENCE_VIEWED',
      payload: { part, sha256: ref.sha256 },
    });
    return { bytes, mime: type.mime };
  }

  /** Borra un objeto de storage de esta alta sin detener la operación si falla (queda en el log para limpiarlo). */
  private async discard(ref: unknown, tenantId: string, keep?: string): Promise<void> {
    const key = (ref as StoredRef | null)?.key;
    if (!key || key === keep) return;
    await this.storage.deleteObject(key, tenantId).catch((error: unknown) => {
      this.log.warn(`No se pudo borrar el objeto ${key} del alta: ${String(error)}`);
    });
  }

  /**
   * Corrige los datos de un alta abierta (tipo, nombre, correo, CURP, RFC). El usuario de acceso no cambia.
   * Si cambia el nombre o la CURP de una INE ya verificada, la verificación se anula: RH debe revisarla otra vez.
   * Con cuenta en Keycloak, el correo y el nombre se corrigen allá primero; si falla, el alta no cambia.
   */
  async update(
    id: string,
    body: {
      tenantId: string;
      actorId: string;
      actorName?: string;
      kind?: OnboardingKind;
      fullName?: string;
      email?: string;
      curp?: string;
      rfc?: string;
    },
  ) {
    const current = await this.load(id, body.tenantId);
    if (isClosed(current.status)) {
      throw new BadRequestException('Esta alta ya está cerrada; sus datos ya no se pueden cambiar.');
    }
    const optional = (v: string | undefined) => (v === undefined ? undefined : v.trim().toUpperCase() || null);
    const next = {
      kind: body.kind,
      fullName: body.fullName === undefined ? undefined : body.fullName.trim().replace(/\s+/g, ' '),
      email: body.email === undefined ? undefined : body.email.trim().toLowerCase(),
      curp: optional(body.curp),
      rfc: optional(body.rfc),
    };
    if (next.fullName !== undefined && next.fullName.length < 2) throw new BadRequestException('El nombre es obligatorio');

    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
      (k) => next[k] !== undefined && next[k] !== (current[k] ?? null),
    );
    if (changed.length === 0) return publicView(current, body.actorId);

    const data: Prisma.OnboardingCaseUpdateInput = current.correctionItems?.includes('DATOS')
      ? { ...this.progress(current, {}, ['DATOS']) }
      : {};
    for (const k of changed) (data as Record<string, unknown>)[k] = next[k];
    const resetIne = current.ineVerified && (changed.includes('fullName') || changed.includes('curp'));
    if (resetIne) {
      data.ineVerified = false;
      data.ineCheck = Prisma.DbNull;
    }

    const touchesAccount = Boolean(current.accountId && this.accounts?.enabled && (changed.includes('email') || changed.includes('fullName')));
    if (touchesAccount) {
      try {
        await this.accounts!.updateUser(current.accountId!, {
          ...(changed.includes('email') ? { email: next.email } : {}),
          ...(changed.includes('fullName') ? accountNames(next.fullName!) : {}),
        });
      } catch (error) {
        if (error instanceof AccountConflictError) {
          throw new ConflictException({ error: 'ACCOUNT_EMAIL_EXISTS', message: 'Ya existe una cuenta con ese correo' });
        }
        throw error;
      }
    }

    let updated: OnboardingCase;
    try {
      updated = await this.prisma.onboardingCase.update({
        where: { id, tenantId: body.tenantId, updatedAt: current.updatedAt },
        data,
      });
    } catch (error) {
      // El alta no cambió: la cuenta vuelve a los datos que tenía para no quedar desfasada.
      if (touchesAccount) {
        await this.accounts!
          .updateUser(current.accountId!, { email: current.email, ...accountNames(current.fullName) })
          .catch(() => undefined);
      }
      if (isStale(error)) throw staleConflict();
      throw error;
    }
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'ONBOARDING_UPDATED',
      // Sin PII: solo qué campos cambiaron.
      payload: { fields: changed, ineVerificationReset: resetIne, accountUpdated: touchesAccount },
    });
    await this.notifyInReview(current, updated);
    return publicView(updated, body.actorId);
  }

  /**
   * Elimina un alta capturada por error o que ya no procede, con su INE y su selfie cifradas y su cuenta.
   * Una identidad que llegó a estar habilitada no se elimina: pudo firmar y su alta respalda esa evidencia.
   * Excepción: con `ONBOARDING_ALLOW_ENABLED_DELETE=true` (pruebas) un admin sí puede, y también se quita su membresía.
   * Los documentos que haya firmado no se tocan. La auditoría encadenada conserva sus eventos y registra la eliminación.
   */
  async remove(
    id: string,
    body: { tenantId: string; tenantUuid?: string; actorId: string; actorName?: string; roles?: string[] },
  ): Promise<void> {
    const current = await this.load(id, body.tenantId);
    const wasEnabled = current.status === 'HABILITADO' || Boolean(current.enabledSignerId);
    if (wasEnabled && !enabledDeleteAllowed()) {
      throw new ConflictException({
        error: 'ONBOARDING_WAS_ENABLED',
        message:
          'Esta identidad estuvo habilitada para firmar: su alta respalda la evidencia y no se elimina. Si debe perder el acceso, recházala.',
      });
    }
    if (wasEnabled) await this.assertEnabledDelete(current, body);
    // Primero la cuenta: si Keycloak no responde no se borra nada y no queda un acceso huérfano.
    if (current.accountId && this.accounts?.enabled) await this.accounts.deleteUser(current.accountId);
    const memberships =
      wasEnabled && current.username && body.tenantUuid
        ? (await this.prisma.tenantMembership.deleteMany({ where: { tenantId: body.tenantUuid, userId: current.username } })).count
        : 0;
    await this.prisma.onboardingCase.delete({ where: { id, tenantId: body.tenantId } });
    await this.discard(current.ineFront, body.tenantId);
    await this.discard(current.ineBack, body.tenantId);
    await this.discard(current.selfie, body.tenantId);
    await this.collab.audit({
      onboardingId: id,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'ONBOARDING_DELETED',
      payload: {
        status: current.status,
        username: current.username,
        accountDeleted: Boolean(current.accountId && this.accounts?.enabled),
        hadIne: Boolean(current.ineFront || current.ineBack),
        hadSelfie: Boolean(current.selfie),
        ...(wasEnabled ? { wasEnabled, enabledSignerId: current.enabledSignerId, membershipDeleted: memberships > 0 } : {}),
      },
    });
  }

  /** Eliminar un alta habilitada (modo de prueba): solo un admin, nunca su propia cuenta ni una que use otro tenant. */
  private async assertEnabledDelete(
    current: OnboardingCase,
    body: { tenantUuid?: string; actorId: string; roles?: string[] },
  ): Promise<void> {
    if (!body.roles?.includes('admin')) {
      throw new ForbiddenException('Solo un administrador puede eliminar un alta que ya estuvo habilitada');
    }
    const username = current.username;
    if (!username) return;
    if (username.toLowerCase() === body.actorId.toLowerCase()) {
      throw new ForbiddenException('No puedes eliminar tu propia cuenta');
    }
    const elsewhere = await runAsSystem('Altas: ¿la cuenta que se va a eliminar tiene acceso a otro tenant?', () =>
      this.prisma.tenantMembership.count({
        where: {
          userId: { equals: username, mode: 'insensitive' },
          ...(body.tenantUuid ? { NOT: { tenantId: body.tenantUuid } } : {}),
        },
      }),
    );
    if (elsewhere > 0) {
      throw new ConflictException({
        error: 'ACCOUNT_IN_OTHER_TENANT',
        message: 'Su cuenta también da acceso a otro espacio de trabajo: revoca la firma en lugar de eliminarla.',
      });
    }
  }
}
