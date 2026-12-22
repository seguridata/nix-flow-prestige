import { assertCanViewRequest, type RequestViewer } from '../common/request-visibility';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { TenantQuotaService } from '../tenant-quotas/tenant-quota.service';
import { createHash, randomBytes } from 'crypto';
import QRCode from 'qrcode';
import type {
  OtpChannel,
  Prisma,
  RequestStatus,
  SignatureMethod,
  SignerRole,
  SignerStatus,
  SigningOrder,
} from '@prisma/client';
import { runWithTenant } from '../prisma/rls';
import { runAsSystem } from '../prisma/tenant-guard';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { EvidenceService } from '../evidence/evidence.service';
import { verificationUrl } from './verification-url';
import { WorkflowService } from '../workflow/workflow.service';
import { SigningRouter } from '../signing/signing.router';
import type { SignProof } from '../signing/signer-adapter';
import { MULTILATERAL_CLOSE_PREFIX, type MultilateralBeginResult } from '../signing/multilateral.adapter';
import { PdfStampService } from '../signing/pdf-stamp.service';
import { requestTimestamp } from '../signing/tsa/rfc3161';
import { StorageService } from '../storage/storage.service';
import type { EncMeta } from '../storage/object-crypto';
import { CONSENT_TEXT, CONSENT_VERSION } from '../consent/consent';
import { CONTRATO_DOS_PARTES } from '../temporal/shared';
import { CollaborationService } from '../collaboration/collaboration.service';
import { SignerMailService } from '../notifications/signer-mail.service';
import { SignaturePolicyService } from '../signing/signature-policy';
import { TenantIdResolver } from '../prisma/tenant-id-resolver';
import { PasskeyCeremonyService } from '../webauthn/passkey-ceremony.service';
import { DocumentsService } from '../documents/documents.service';
import { OtpService } from '../ceremony/otp.service';
import { SigningSessionService, type SessionAuthorization } from './signing-session.service';
import { IdCaptureService } from '../ceremony/id-capture.service';
import { IdentityVerificationService } from '../ceremony/idv/identity-verification.service';
import { CeremonyProofsService } from '../ceremony/ceremony-proofs.service';
import { allowedMethodsForRequest, assertMultilateralCombination, creationWarnings } from './allowed-methods';
import {
  allowedMethodsForSigner,
  assertMultilateralCanStart,
  assertRulesSatisfiable,
  assertSignerCanUse,
  effectiveRule,
  pendingSteps,
  validateRule,
} from './method-rule';
import { STABLE_ORDER, finishPage, mapPage, pageArgs, prismaPage, type PageQueryDto } from '../common/pagination';

export type { SignatureMethod, SigningOrder, SignerRole, OtpChannel };

const INCLUDE_SIGNERS = { signers: { orderBy: { sortOrder: 'asc' as const } } };

export { verificationUrl };
const CLOSED_REQUEST: string[] = ['COMPLETADA', 'RECHAZADA', 'EXPIRADA'];

/** Lo que necesitan los candados de identidad de una solicitud. */
type IdentityLockRequest = { id: string; tenantId: string; requireIdScan: boolean; requireIneValidation: boolean; requireLiveness: boolean };
const OPEN_REQUEST: RequestStatus[] = ['PENDIENTE', 'EN_FIRMA'];
const OPEN_SIGNER: SignerStatus[] = ['PENDIENTE', 'EN_PROCESO'];
/** La transacción de firma incluye I/O de storage y del adaptador (PAdES/biometría). */
const SIGN_TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 };
/**
 * MULTILATERAL hace hasta 6 llamadas remotas en serie (inicio de sesión, crear, hash, registrar, finalizar y
 * estado), cada una con hasta 15 s: 30 s no alcanzan, y un rollback con el servicio ya actualizado lo
 * recupera el `MultilateralLedger`, pero conviene que no ocurra por tiempo.
 */
/** Cuerpo de `multilateral/begin` ya resuelto por el controlador (firmante de la sesión o del enlace, IP/UA reales). */
type MultilateralBeginInput = {
  signerId: string;
  certificate: string;
  passkeyAssertionId?: string;
  otpVerificationId?: string;
  /** Sesión de firma ya verificada (sustituye a `passkeyAssertionId` y `otpVerificationId`). */
  signingSessionId?: string;
  consentAccepted?: boolean;
  ip?: string;
  userAgent?: string;
};

const MULTILATERAL_SIGN_TX_OPTIONS = { timeout: 120_000, maxWait: 10_000 };

/** Respuesta mínima de `sign()`: nunca el PDF ni datos de otros firmantes. */
export interface SignOutcome {
  status: SignerStatus;
  signedAt: Date | null;
  requestStatus: RequestStatus;
  /** ADR-009 — pasos de la regla que aún le faltan al firmante (vacío si ya cumplió). */
  pendingSteps: SignatureMethod[][];
}

/**
 * ADR-009 — a cada firmante le agrega `pendingSteps` (lo que le falta de su regla) y `allowedMethodsNow` (lo que
 * puede usar hoy, según su regla y el estado del PDF).
 */
function withSignerRules<
  R extends { methods: SignatureMethod[]; signers: { status: string; usedMethod?: SignatureMethod | null; methodRule?: unknown; completedMethods?: SignatureMethod[] | null }[] },
>(request: R) {
  return {
    ...request,
    signers: request.signers.map((s) => ({
      ...s,
      pendingSteps: pendingSteps(effectiveRule(s.methodRule, request.methods), s.completedMethods ?? []),
      allowedMethodsNow: allowedMethodsForSigner(request, s),
    })),
  };
}

interface ActorSigner {
  id: string;
  signerId: string;
  status: string;
  sortOrder: number;
  delegatedTo: string | null;
}

/**
 * Filas de `Signer` en las que `actorId` puede actuar: la suya propia SÓLO si no
 * la delegó (tras delegar, el firmante original ya no firma ni rechaza) o
 * aquéllas que le delegaron a él.
 */
function actingCandidates<T extends ActorSigner>(signers: T[], actorId: string): T[] {
  return signers.filter((s) => (s.delegatedTo ? s.delegatedTo === actorId : s.signerId === actorId));
}

/** Prefiere la fila abierta de menor orden; si no hay, la primera candidata. */
function pickSigner<T extends ActorSigner>(candidates: T[]): T | undefined {
  const open = candidates
    .filter((s) => (OPEN_SIGNER as string[]).includes(s.status))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  return open[0] ?? candidates[0];
}

/** Límite para mandar tarde el correo de «completado» de un expediente sellado en diferido. */
const MAIL_LATE_LIMIT_MS = 7 * 24 * 3600 * 1000;

@Injectable()
export class SignatureRequestsService {
  private readonly log = new Logger(SignatureRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
    private readonly evidence: EvidenceService,
    private readonly workflow: WorkflowService,
    private readonly signing: SigningRouter,
    private readonly stamp: PdfStampService,
    private readonly storage: StorageService,
    private readonly collab: CollaborationService,
    private readonly mail: SignerMailService,
    private readonly policyService: SignaturePolicyService,
    private readonly passkeys: PasskeyCeremonyService,
    private readonly documents: DocumentsService,
    private readonly tenantIds: TenantIdResolver,
    private readonly otp: OtpService,
    private readonly idCapture: IdCaptureService,
    private readonly proofs: CeremonyProofsService,
    private readonly sessions: SigningSessionService,
    private readonly idv: IdentityVerificationService,
    @Optional() private readonly quotas?: TenantQuotaService,
  ) {}

  consentText() {
    return { version: CONSENT_VERSION, text: CONSENT_TEXT };
  }

  capabilities() {
    return this.signing.capabilities();
  }

  /** Proveedores de verificación de identidad y si están configurados (los apagados no se ofrecen al enviar). */
  identityProviders() {
    return this.idv.availability();
  }

  signaturePolicy(tenantId: string) {
    return this.policyService.resolve(tenantId);
  }

  /**
   * Normaliza la identidad de los firmantes contra `TenantMembership`. Si el
   * `signerId` o el correo entrante coincide (sin distinguir mayúsculas) con un
   * miembro activo del tenant, se adopta su `userId` canónico y se completan
   * nombre/correo que falten. Los que no coinciden quedan como firmantes
   * externos (solo correo + enlace de un solo uso), como antes.
   */
  private async resolveSigners<T extends { signerId: string; name?: string; email?: string; role?: SignerRole }>(
    tenantId: string,
    signers: T[],
  ): Promise<T[]> {
    // `tenantId` (del JWT) puede venir como slug o como id; `TenantMembership.tenantId`
    // guarda el uuid: se traduce y se filtra por la columna (lo que exige la guarda).
    const tenantUuid = await this.tenantIds.toId(tenantId);
    const members = tenantUuid
      ? await this.prisma.tenantMembership.findMany({
          where: { tenantId: tenantUuid, active: true },
          select: { userId: true, name: true, email: true },
        })
      : [];
    const byKey = new Map<string, { userId: string; name: string | null; email: string | null }>();
    for (const m of members) {
      byKey.set(m.userId.toLowerCase(), m);
      if (m.email) byKey.set(m.email.toLowerCase(), m);
    }
    const resolved = signers.map((s) => {
      const hit =
        byKey.get(s.signerId.trim().toLowerCase()) ??
        (s.email ? byKey.get(s.email.trim().toLowerCase()) : undefined);
      if (!hit) return s;
      return {
        ...s,
        signerId: hit.userId,
        name: s.name ?? hit.name ?? undefined,
        email: s.email ?? hit.email ?? undefined,
      };
    });
    // La misma persona dos veces (p. ej. una por usuario y otra por correo) chocaba con el índice único
    // (signatureRequestId, signerId) y salía como un P2002 genérico («Ya existe un registro…»). Se rechaza antes,
    // con un mensaje que dice quién está repetido.
    const seen = new Set<string>();
    for (const s of resolved) {
      const id = s.signerId.trim().toLowerCase();
      if (seen.has(id)) {
        throw new BadRequestException({
          error: 'DUPLICATE_SIGNER',
          message: `El firmante ${s.name ?? s.signerId} aparece más de una vez en la solicitud`,
        });
      }
      seen.add(id);
    }
    return resolved;
  }

  /**
   * SECUENCIAL — tras cerrar una firma y quedar la solicitud EN_FIRMA, avisa al
   * siguiente firmante pendiente del orden ("es tu turno"): notificación in-app,
   * correo de invitación, prioridad alta en su tarea y evento de auditoría.
   * Idempotente: si ya hay un `SIGNATURE_TURN` para ese firmante, no repite.
   */
  private async notifyNextInSequence(request: {
    id: string;
    documentId: string;
    tenantId: string;
    signers: { signerId: string; name: string | null; status: string; sortOrder: number }[];
  }) {
    const next = [...request.signers]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .find((s) => s.status === 'PENDIENTE');
    if (!next) return;

    const already = await this.prisma.processAuditEvent.count({
      where: {
        tenantId: request.tenantId,
        signatureRequestId: request.id,
        action: 'SIGNATURE_TURN',
        payload: { path: ['signerId'], equals: next.signerId },
      },
    });
    if (already > 0) return;

    const doc = await this.prisma.document.findUnique({
      where: { id: request.documentId, tenantId: request.tenantId },
      select: { filename: true },
    });
    const docTitle = doc?.filename ?? 'un documento';

    await this.collab.notify(
      next.signerId,
      'Es tu turno de firmar',
      `Ya puedes firmar «${docTitle}».`,
      '/inbox',
      request.tenantId,
    );
    await this.mail.sendInvite(request.id, next.signerId).catch(() => undefined);
    await this.prisma.humanTask.updateMany({
      where: {
        tenantId: request.tenantId,
        signatureRequestId: request.id,
        status: { in: ['CREADA', 'ASIGNADA'] },
        OR: [{ signerId: next.signerId }, { delegatedFrom: next.signerId }],
      },
      data: { priority: 2 },
    });
    await this.collab.audit({
      signatureRequestId: request.id,
      documentId: request.documentId,
      actorId: 'system',
      action: 'SIGNATURE_TURN',
      payload: { signerId: next.signerId, sortOrder: next.sortOrder },
    });
  }

  /** Sprint 5 — defaults reutilizables. `templateId` llena lo que el cuerpo no traiga explícito. */
  async createTemplate(body: {
    tenantId: string;
    name: string;
    order?: SigningOrder;
    otpChannel?: OtpChannel;
    requireIdScan?: boolean;
    allowedMethods: SignatureMethod[];
    requirePasskey?: boolean;
    slaHours?: number;
  }) {
    assertMultilateralCombination(body.allowedMethods);
    assertOneTimeCertVerified(body.allowedMethods, body.otpChannel ?? 'NONE', body.requirePasskey ?? false);
    return this.prisma.envelopeTemplate.create({
      data: {
        tenantId: body.tenantId,
        name: body.name,
        order: body.order ?? 'SECUENCIAL',
        otpChannel: body.otpChannel ?? 'NONE',
        requireIdScan: body.requireIdScan ?? false,
        allowedMethods: body.allowedMethods,
        requirePasskey: body.requirePasskey ?? false,
        slaHours: body.slaHours ?? 72,
      },
    });
  }

  listTemplates(tenantId: string) {
    return this.prisma.envelopeTemplate.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  /**
   * Internal template execution context. The HTTP creation DTO never supplies it.
   * A format pins a version: publishing a successor must not invalidate a version
   * that was already published and remains immutable in the process history.
   */
  async assertDocumentTemplateProcess(documentTemplateId: string, tenantId: string) {
    const template = await this.prisma.documentTemplate.findFirst({
      where: { id: documentTemplateId, tenantId },
      select: { flowKey: true, flowVersion: true },
    });
    if (!template) throw new NotFoundException('Formato no encontrado');
    if (!template.flowKey && template.flowVersion == null) return null;
    if (!template.flowKey || !Number.isInteger(template.flowVersion) || template.flowVersion! < 1) {
      throw new BadRequestException('La asociación del formato con su flujo está incompleta');
    }
    // As in the catalogue, any tenant-owned version shadows the platform key.
    // Never fall back to a platform version when a tenant override owns this key.
    const own = await this.prisma.processDefinition.findFirst({
      where: { tenantId, key: template.flowKey }, select: { id: true },
    });
    const sourceTenantId = own ? tenantId : 'platform';
    const definition = await this.prisma.processDefinition.findFirst({
      where: { tenantId: sourceTenantId, key: template.flowKey, version: template.flowVersion! },
      select: { key: true, version: true, published: true, publishedAt: true, flow: true },
    });
    if (!definition?.flow || (!definition.published && !definition.publishedAt)) {
      throw new BadRequestException('La versión del flujo asociada al formato no existe o nunca se publicó. Pide al administrador que revise su asociación.');
    }
    return { key: definition.key, version: definition.version, sourceTenantId };
  }

  async create(body: {
    documentId: string;
    templateId?: string;
    methods?: SignatureMethod[];
    order?: SigningOrder;
    requestedBy?: string;
    requestedByName?: string;
    tenantId: string;
    slaHours?: number;
    signers: { signerId: string; name?: string; email?: string; role?: SignerRole; methods?: SignatureMethod[][] }[];
    /** ADR-009 — regla para los firmantes que no traen la suya («todos con …»). */
    signerRule?: SignatureMethod[][];
    requirePasskey?: boolean;
    otpChannel?: OtpChannel;
    requireIdScan?: boolean;
    requireIneValidation?: boolean;
    requireLiveness?: boolean;
  }, source?: { documentTemplateId: string }) {
    await this.quotas?.assertCanCreateSignatureRequest(body.tenantId);
    // Only a trusted in-process caller can supply `source`; arbitrary fields
    // such as processKey/flowKey in the HTTP body cannot select an execution.
    const templateProcess = source
      ? await this.assertDocumentTemplateProcess(source.documentTemplateId, body.tenantId)
      : null;
    let template: {
      order: SigningOrder;
      otpChannel: OtpChannel;
      requireIdScan: boolean;
      allowedMethods: SignatureMethod[];
      requirePasskey: boolean;
      slaHours: number;
    } | null = null;
    if (body.templateId) {
      template = await this.prisma.envelopeTemplate.findFirst({
        where: { id: body.templateId, tenantId: body.tenantId },
      });
      if (!template) throw new NotFoundException(`Plantilla ${body.templateId} no encontrada`);
    }

    // Sin lista explícita ni de plantilla, los métodos de la solicitud son la unión de las reglas por firmante.
    const ruleMethods = [...new Set(body.signers.flatMap((s) => (s.methods ?? body.signerRule ?? []).flat()))];
    const methods = body.methods?.length
      ? body.methods
      : template?.allowedMethods?.length
        ? template.allowedMethods
        : body.signers.every((s) => s.methods ?? body.signerRule)
          ? ruleMethods
          : [];
    if (!methods.length) {
      throw new BadRequestException('Debes autorizar al menos un método de firma');
    }
    // La firma avanzada no se combina con PAdES, venga la lista del cuerpo o de la plantilla.
    assertMultilateralCombination(methods);
    if (methods.includes('MULTILATERAL')) {
      const multilateral = this.signing.capabilities().find((c) => c.method === 'MULTILATERAL');
      if (multilateral && multilateral.configured === false) {
        throw new BadRequestException(
          'La firma avanzada (MULTILATERAL) no está disponible: el servicio no está configurado',
        );
      }
    }
    const requirePasskey = body.requirePasskey ?? template?.requirePasskey ?? false;
    const otpChannel = body.otpChannel ?? template?.otpChannel ?? 'NONE';
    const requireIdScan = body.requireIdScan ?? template?.requireIdScan ?? false;
    const requireIneValidation = body.requireIneValidation ?? false;
    const requireLiveness = body.requireLiveness ?? false;
    // Un proveedor sin credenciales no se ofrece: no se crea una solicitud imposible de firmar.
    if (requireIneValidation) this.idv.assertProviderUsable('VERIFICAMEX');
    if (requireLiveness) this.idv.assertProviderUsable('VERIFF');
    // El certificado de un solo uso se emite tras validar al firmante: la solicitud debe exigir OTP o passkey.
    assertOneTimeCertVerified(methods, otpChannel, requirePasskey);
    // Métodos que dependen de configuración: no se crea una solicitud imposible de completar.
    for (const m of ['VIDEOFIRMA', 'CERTIFICADO_UNICO'] as const) {
      if (!methods.includes(m)) continue;
      const cap = this.signing.capabilities().find((c) => c.method === m);
      if (cap && cap.configured === false) {
        throw new BadRequestException(`El método ${m} no está disponible: ${cap.reason ?? 'falta configuración'}`);
      }
    }

    // A-07 — el documento debe ser del tenant del solicitante.
    const doc = await this.prisma.document.findFirst({
      where: { id: body.documentId, tenantId: body.tenantId },
      select: { id: true, tenantId: true, caseId: true, attachmentKey: true },
    });
    if (!doc) throw new NotFoundException(`Documento ${body.documentId} no encontrado`);
    // ADR-008 — un anexo es evidencia adjunta, no un documento a firmar.
    if (doc.attachmentKey) throw new BadRequestException('Un anexo no se puede enviar a firma');

    // BIOMETRICA sólo si hay proveedor configurado: si no, la solicitud nacería
    // con un método imposible de completar.
    if (methods.includes('BIOMETRICA')) {
      const bio = this.signing.capabilities().find((c) => c.method === 'BIOMETRICA');
      if (bio && bio.configured === false) {
        throw new BadRequestException(
          `La firma biométrica no está disponible: ${bio.reason ?? 'falta configurar la validación de INE'}`,
        );
      }
    }

    // M10 — política de firma del tenant: valida los métodos y aplica defaults.
    const policy = await this.policyService.resolve(body.tenantId);
    const enforced = this.policyService.enforce(policy, {
      methods,
      order: body.order ?? template?.order,
      slaHours: body.slaHours ?? template?.slaHours,
    });
    const slaHours = enforced.slaHours;
    const expiresAt = new Date(Date.now() + slaHours * 3600_000);
    // Resuelve la identidad de cada firmante contra el directorio del tenant:
    // si coincide un miembro registrado, se usa su `userId` canónico para que
    // la solicitud caiga en su bandeja (que filtra por username, no por correo).
    const signers = await this.resolveSigners(doc.tenantId, body.signers);
    // ADR-009 — reglas Y/O por firmante: se validan contra los métodos de la solicitud y contra el orden.
    const rules = signers.map((s) => {
      const raw = s.methods ?? body.signerRule;
      return raw ? validateRule(raw, methods, s.name ?? s.signerId) : null;
    });
    assertRulesSatisfiable(
      enforced.order,
      signers.map((s, i) => ({ who: s.name ?? s.signerId, rule: rules[i] ?? effectiveRule(null, methods) })),
    );
    await this.assertExternalsCanSign(doc.tenantId, signers, {
      passkey: requirePasskey,
      totp: otpChannel === 'TOTP',
      rules: signers.map((_, i) => rules[i] ?? effectiveRule(null, methods)),
    });
    // FREEZE obligatorio: el canónico se congela (con verificación de hash
    // contra storage) antes de abrir la solicitud. Idempotente si ya lo estaba.
    await this.documents.freeze(doc.id, doc.tenantId, body.requestedBy ?? 'system', body.requestedByName);
    // Verificador público: código aleatorio de 96 bits (no revela el id interno) y, si hay web pública, QR en la
    // copia de ceremonia antes de cualquier firma (los PAdES posteriores lo cubren).
    const verificationCode = randomBytes(12).toString('base64url');
    await this.stampVerificationQr(doc.id, doc.tenantId, verificationCode);
    const created = await this.prisma.signatureRequest.create({
      data: {
        documentId: body.documentId,
        tenantId: doc.tenantId,
        methods,
        order: enforced.order,
        requestedBy: body.requestedBy,
        requestedByName: body.requestedByName,
        slaHours,
        expiresAt,
        policyVersion: policy.version,
        policySnapshot: policy as unknown as object,
        requirePasskey,
        otpChannel,
        requireIdScan,
        requireIneValidation,
        requireLiveness,
        verificationCode,
        signers: {
          create: signers.map((s, index) => ({
            signerId: s.signerId,
            name: s.name,
            email: s.email,
            role: s.role ?? 'FIRMANTE',
            sortOrder: index,
            ...(rules[index] ? { methodRule: rules[index] as unknown as Prisma.InputJsonValue } : {}),
          })),
        },
      },
      include: INCLUDE_SIGNERS,
    });

    // M07 — «fuera de oficina»: fija la delegación en `Signer` ANTES de arrancar
    // el flujo, para que las tareas humanas se siembren ya a nombre del suplente.
    await this.applyOutOfOffice(
      created.id,
      created.documentId,
      created.signers.map((s) => ({ signerId: s.signerId, name: s.name })),
      created.tenantId,
    );

    await this.workflow.startInstance(templateProcess?.key ?? CONTRATO_DOS_PARTES, doc.caseId ?? created.id, {
      signatureRequestId: created.id,
      documentId: created.documentId,
      order: created.order,
      slaHours,
      signers: created.signers.map((s) => ({ signerId: s.signerId, name: s.name ?? undefined })),
    }, body.tenantId);

    await this.collab.audit({
      signatureRequestId: created.id,
      documentId: created.documentId,
      actorId: body.requestedBy ?? 'system',
      actorName: body.requestedByName,
      action: 'REQUEST_CREATED',
      payload: {
        methods,
        order: created.order,
        slaHours,
        policyVersion: policy.version,
        policySource: policy.source,
        ...(source ? { documentTemplateId: source.documentTemplateId } : {}),
        processKey: templateProcess?.key ?? CONTRATO_DOS_PARTES,
        ...(templateProcess ? { processVersion: templateProcess.version, processDefinitionTenantId: templateProcess.sourceTenantId } : {}),
      },
    });
    // Aviso in-app: en SECUENCIAL solo al primer firmante del orden; los demás
    // reciben el suyo al pasarles el turno (`notifyNextInSequence`). En PARALELO,
    // a todos de una vez.
    const notifyAtCreate =
      created.order === 'SECUENCIAL' ? created.signers.slice(0, 1) : created.signers;
    for (const signer of notifyAtCreate) {
      await this.collab.notify(
        signer.signerId,
        'Documento por firmar',
        `${body.requestedByName ?? 'Prestige'} te envió un documento.`,
        `/documents/${created.documentId}`,
        created.tenantId,
      );
    }

    // M13 — correo de invitación con enlace de un solo uso.
    if (created.order === 'SECUENCIAL') {
      const first = created.signers[0];
      if (first) await this.mail.sendInvite(created.id, first.signerId).catch(() => undefined);
    } else {
      await this.mail.sendInvites(created.id).catch(() => undefined);
    }

    // Los firmantes posteriores a una firma DIGITAL no podrán usar métodos
    // visuales (ver allowed-methods.ts): se avisa, no se rechaza.
    const warnings = creationWarnings(created.order, methods);
    return { ...(await this.getOrThrow(created.id, doc.tenantId)), warnings };
  }

  /** Listado paginado (ver `common/pagination`): array sin limit/cursor, `{items,nextCursor}` con ellos. */
  async list(
    signerId: string | undefined,
    status: string | undefined,
    documentId: string | undefined,
    requestedBy: string | undefined,
    tenantId: string,
    page?: PageQueryDto,
  ) {
    const args = pageArgs(page);
    const rows = await this.findRequests({ signerId, status, documentId, requestedBy, tenantId }, prismaPage(args));
    return mapPage(finishPage(rows, args), (r) => ({ ...withSignerRules(r), allowedMethodsNow: allowedMethodsForRequest(r) }));
  }

  /** Igual que `list` pero siempre array (tope 200); lo usa la bandeja (inbox). */
  listAll(signerId: string | undefined, status: string | undefined, documentId: string | undefined, requestedBy: string | undefined, tenantId: string) {
    return this.findRequests({ signerId, status, documentId, requestedBy, tenantId }, prismaPage(pageArgs()));
  }

  private findRequests(
    f: { signerId?: string; status?: string; documentId?: string; requestedBy?: string; tenantId: string },
    pg: { take: number; skip?: number; cursor?: { id: string } },
  ) {
    // Prisma ignora `tenantId: undefined` (equivale a SIN filtro): sin tenant, nada.
    if (!f.tenantId) return Promise.resolve([] as Awaited<ReturnType<typeof this.findRequestsRaw>>);
    return this.findRequestsRaw(f, pg);
  }

  private findRequestsRaw(
    f: { signerId?: string; status?: string; documentId?: string; requestedBy?: string; tenantId: string },
    pg: { take: number; skip?: number; cursor?: { id: string } },
  ) {
    return this.prisma.signatureRequest.findMany({
      where: {
        tenantId: f.tenantId,
        documentId: f.documentId,
        requestedBy: f.requestedBy,
        status: f.status ? (f.status as never) : undefined,
        signers: f.signerId
          ? { some: { OR: [{ signerId: f.signerId }, { delegatedTo: f.signerId }] } }
          : undefined,
      },
      include: INCLUDE_SIGNERS,
      orderBy: STABLE_ORDER,
      ...pg,
    });
  }

  async getOrThrow(id: string, tenantId: string) {
    // Falla cerrado: sin tenant no hay filtro posible, así que se rechaza en vez de omitirlo.
    if (!tenantId) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);
    const found = await this.prisma.signatureRequest.findFirst({
      where: { id, tenantId },
      include: INCLUDE_SIGNERS,
    });
    if (!found) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);
    return found;
  }

  /**
   * SIN filtro de tenant. Existe SÓLO para el portal público por token: el
   * enlace de un solo uso (ya validado por el controller) es lo que identifica
   * la solicitud y de ella sale el tenant. Nunca llamarlo con un id que venga
   * de una sesión de usuario: ahí se usa `getOrThrow(id, tenantId)`.
   */
  async getOrThrowUnscoped(id: string) {
    const scope = await runAsSystem('Portal publico: resolver solo tenant de solicitud ligada a token ya validado', () =>
      this.prisma.signatureRequest.findUnique({ where: { id }, select: { tenantId: true } }),
    );
    if (!scope) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);
    return this.getOrThrow(id, scope.tenantId);
  }

  /** Estado de la solicitud + `allowedMethodsNow` (métodos usables hoy según el estado del PDF). */
  async getStatus(id: string, tenantId: string, viewer?: RequestViewer) {
    await assertCanViewRequest(this.prisma, id, tenantId, viewer);
    const found = await this.getOrThrow(id, tenantId);
    return { ...withSignerRules(found), allowedMethodsNow: allowedMethodsForRequest(found) };
  }

  /** Ejecuta un efecto post-commit sin que su fallo tumbe la respuesta; devuelve si tuvo éxito. */
  private async safe(label: string, fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (error) {
      this.log.error(`${label} falló: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Fila de `Signer` sobre la que puede actuar `actorId`. `undefined` si no es
   * firmante; 403 si lo era pero delegó su firma (ya no puede actuar).
   */
  private resolveActor<T extends ActorSigner>(signers: T[], actorId: string): T | undefined {
    const signer = pickSigner(actingCandidates(signers, actorId));
    if (signer) return signer;
    if (signers.some((s) => s.signerId === actorId && s.delegatedTo)) {
      throw new ForbiddenException('Delegaste esta firma: ya no puedes actuar sobre ella');
    }
    return undefined;
  }

  private outcome(
    request: {
      status: RequestStatus;
      methods: SignatureMethod[];
      signers: { id: string; status: SignerStatus; signedAt: Date | null; methodRule?: unknown; completedMethods?: SignatureMethod[] | null }[];
    },
    signerRowId: string,
  ): SignOutcome {
    const row = request.signers.find((s) => s.id === signerRowId);
    return {
      status: row?.status ?? 'PENDIENTE',
      signedAt: row?.signedAt ?? null,
      requestStatus: request.status,
      pendingSteps:
        row && row.status !== 'FIRMADO' && row.status !== 'RECHAZADO'
          ? pendingSteps(effectiveRule(row.methodRule, request.methods), row.completedMethods ?? [])
          : [],
    };
  }

  private async writeConsent(id: string, signerId: string, ip?: string, userAgent?: string) {
    const ipHash = createHash('sha256').update(ip ?? '0.0.0.0').digest('hex').slice(0, 32);
    const userAgentHash = userAgent
      ? createHash('sha256').update(userAgent).digest('hex').slice(0, 32)
      : null;
    // Idempotente: si ya aceptó la versión vigente se devuelve el registro
    // existente SIN reescribirlo (la prueba original de IP/UA/fecha no se pisa).
    // La unicidad [signatureRequestId, signerId, textVersion] del modelo cubre
    // la carrera de doble clic: el perdedor captura P2002 y relee el ganador.
    const key = {
      signatureRequestId_signerId_textVersion: {
        signatureRequestId: id,
        signerId,
        textVersion: CONSENT_VERSION,
      },
    };
    const existing = await this.prisma.consentAcceptance.findUnique({ where: key });
    if (existing) return existing;
    try {
      return await this.prisma.consentAcceptance.create({
        data: { signatureRequestId: id, signerId, textVersion: CONSENT_VERSION, ipHash, userAgentHash },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') {
        const winner = await this.prisma.consentAcceptance.findUnique({ where: key });
        if (winner) return winner;
      }
      throw e;
    }
  }

  /** Registra el consentimiento si se acepta ahora; si no, exige una aceptación previa de la versión vigente. */
  private async ensureConsent(
    id: string,
    body: { signerId: string; consentAccepted?: boolean; ip?: string; userAgent?: string },
  ): Promise<void> {
    if (body.consentAccepted) {
      await this.writeConsent(id, body.signerId, body.ip, body.userAgent);
      return;
    }
    const consent = await this.prisma.consentAcceptance.findUnique({
      where: {
        signatureRequestId_signerId_textVersion: {
          signatureRequestId: id,
          signerId: body.signerId,
          textVersion: CONSENT_VERSION,
        },
      },
    });
    if (!consent) {
      throw new BadRequestException('Debes aceptar el consentimiento versionado antes de firmar');
    }
  }

  /** Portal público por token: el tenant sale de la solicitud ligada al enlace (ver `getOrThrowUnscoped`). */
  async recordConsentFromPublicLink(
    id: string,
    body: { signerId: string; ip?: string; userAgent?: string },
  ) {
    const request = await this.getOrThrowUnscoped(id);
    return runWithTenant(request.tenantId, () => this.recordConsent(id, body, request.tenantId));
  }

  /** Desde sesión: el controller siempre pasa el tenant del usuario. */
  async recordConsent(
    id: string,
    body: { signerId: string; ip?: string; userAgent?: string },
    tenantId: string,
  ) {
    const request = await this.getOrThrow(id, tenantId);
    if (!this.resolveActor(request.signers, body.signerId)) {
      throw new NotFoundException(`Firmante ${body.signerId} no está en la solicitud ${id}`);
    }
    return this.writeConsent(id, body.signerId, body.ip, body.userAgent);
  }

  /**
   * Portal público: el PDF que el firmante del enlace está por firmar. Se niega con la solicitud cerrada o vencida y si
   * el firmante ya actuó. La primera lectura de cada firmante queda en la cadena de auditoría.
   */
  async documentForPublicLink(id: string, body: { signerId: string; ip?: string; userAgent?: string }) {
    const request = await this.getOrThrowUnscoped(id);
    return runWithTenant(request.tenantId, async () => {
      const signer = this.resolveActor(request.signers, body.signerId);
      if (!signer) throw new NotFoundException(`Firmante ${body.signerId} no está en la solicitud ${id}`);
      const expired = Boolean(request.expiresAt && request.expiresAt.getTime() <= Date.now());
      if (expired || CLOSED_REQUEST.includes(request.status) || !(OPEN_SIGNER as string[]).includes(signer.status)) {
        throw new GoneException('El documento ya no está disponible desde este enlace');
      }
      const doc = await this.prisma.document.findFirst({
        where: { id: request.documentId, tenantId: request.tenantId },
        select: { presentedObjectKey: true },
      });
      const content = doc?.presentedObjectKey
        ? await this.documents.getPresented(request.documentId, request.tenantId)
        : await this.documents.getContent(request.documentId, request.tenantId);
      const seen = await this.prisma.processAuditEvent.count({
        where: { tenantId: request.tenantId, signatureRequestId: id, action: 'DOCUMENT_VIEWED', actorId: body.signerId },
      });
      if (seen === 0) {
        await this.collab.audit({
          signatureRequestId: id,
          documentId: request.documentId,
          actorId: body.signerId,
          action: 'DOCUMENT_VIEWED',
          payload: { ip: body.ip, userAgent: body.userAgent },
        });
      }
      return content;
    });
  }

  /**
   * Reenvía a un firmante pendiente su correo con un enlace nuevo (el anterior venció o se perdió). Los enlaces previos
   * siguen su propia caducidad y se invalidan todos juntos al firmar.
   */
  async resendInvite(id: string, body: { signerId: string; actorId: string; actorName?: string }, tenantId: string) {
    const request = await this.getOrThrow(id, tenantId);
    if (CLOSED_REQUEST.includes(request.status) || (request.expiresAt && request.expiresAt.getTime() <= Date.now())) {
      throw new ConflictException('La solicitud ya se cerró o venció: no se puede reenviar el enlace');
    }
    const signer = request.signers.find((s) => s.signerId === body.signerId);
    if (!signer) throw new NotFoundException(`Firmante ${body.signerId} no está en la solicitud ${id}`);
    if (!(OPEN_SIGNER as string[]).includes(signer.status)) throw new ConflictException('Esta persona ya firmó o rechazó');
    if (signer.delegatedTo) throw new ConflictException('Esta firma está delegada: el suplente firma desde su bandeja');
    if (!signer.email) throw new BadRequestException('Esta persona no tiene correo en la solicitud');
    if (
      request.order === 'SECUENCIAL' &&
      request.signers.some((s) => s.sortOrder < signer.sortOrder && (OPEN_SIGNER as string[]).includes(s.status))
    ) {
      throw new ConflictException('Todavía no es su turno: recibirá su enlace cuando firmen los anteriores');
    }
    // Un reenvío por minuto y persona: la clave única del correo absorbe el doble clic y a dos personas a la vez.
    const queued = await this.mail.resendInvite(id, signer.signerId, tenantId, Math.floor(Date.now() / 60_000));
    if (!queued) throw new ConflictException('El enlace se acaba de reenviar. Espera un minuto para mandarlo otra vez');
    await this.collab.audit({
      signatureRequestId: id,
      documentId: request.documentId,
      actorId: body.actorId,
      actorName: body.actorName,
      action: 'INVITE_RESENT',
      payload: { signerId: signer.signerId },
    });
    return { sentTo: signer.email };
  }

  /** Lo mismo que valida `create`, para quien debe saberlo antes de crear el expediente y el documento (formatos). */
  async assertSignersCanComplete(input: {
    tenantId: string;
    signers: { signerId: string; name?: string; email?: string }[];
    methods: SignatureMethod[];
    requirePasskey: boolean;
    otpChannel: string;
  }): Promise<void> {
    const signers = await this.resolveSigners(input.tenantId, input.signers);
    await this.assertExternalsCanSign(input.tenantId, signers, {
      passkey: input.requirePasskey,
      totp: input.otpChannel === 'TOTP',
      rules: signers.map(() => effectiveRule(null, input.methods)),
    });
  }

  /**
   * Un firmante externo (sin membresía activa) no tiene dónde registrar una passkey ni una app autenticadora: exigirlas
   * crearía una solicitud que nunca podría firmar. Se rechaza al enviar y se dice a quién le afecta.
   */
  private async assertExternalsCanSign(
    tenantId: string,
    signers: { signerId: string; name?: string }[],
    needs: { passkey: boolean; totp: boolean; rules: (SignatureMethod[][])[] },
  ): Promise<void> {
    const onlyPasskey = (rule: SignatureMethod[][]) => rule.some((step) => step.every((m) => m === 'PASSKEY'));
    const affected = signers.filter((_, i) => needs.passkey || needs.totp || onlyPasskey(needs.rules[i] ?? []));
    if (!affected.length) return;
    const ids = affected.map((s) => s.signerId);
    const tenantUuid = await this.tenantIds.toId(tenantId);
    const members = tenantUuid
      ? await this.prisma.tenantMembership.findMany({ where: { tenantId: tenantUuid, active: true, userId: { in: ids } }, select: { userId: true } })
      : [];
    const internal = new Set(members.map((m) => m.userId));
    const external = affected.find((s) => !internal.has(s.signerId));
    if (!external) return;
    throw new BadRequestException({
      error: 'EXTERNAL_SIGNER_CANNOT_COMPLETE',
      message:
        `${external.name ?? external.signerId} no pertenece a tu organización y no puede usar ` +
        `${needs.totp ? 'una app autenticadora' : 'passkey'}. Elige otra firma o pide el código por correo.`,
    });
  }

  /** Descarga de la copia firmada desde el portal público: queda en la cadena de auditoría. */
  async recordSignedCopyDownload(
    id: string,
    body: { signerId: string; ip?: string; userAgent?: string },
  ) {
    // Portal público por token (sin tenant de sesión): ver `getOrThrowUnscoped`.
    const request = await this.getOrThrowUnscoped(id);
    await runWithTenant(request.tenantId, () =>
      this.collab.audit({
        signatureRequestId: id,
        documentId: request.documentId,
        actorId: body.signerId,
        action: 'SIGNED_COPY_DOWNLOADED',
        payload: { ip: body.ip, userAgent: body.userAgent },
      }),
    );
  }

  /** Marca la solicitud EXPIRADA (si sigue abierta) y avisa al workflow. */
  private async expire(request: { id: string; documentId: string; tenantId: string }) {
    const closed = await this.prisma.signatureRequest.updateMany({
      where: { id: request.id, tenantId: request.tenantId, status: { in: OPEN_REQUEST } },
      data: { status: 'EXPIRADA' },
    });
    if (closed.count === 0) return;
    await this.collab.audit({
      signatureRequestId: request.id,
      documentId: request.documentId,
      actorId: 'system',
      action: 'REQUEST_EXPIRED',
    });
    await this.safe('workflow.signalRejected(expire)', () =>
      this.workflow.signalRejected(request.id, 'system', request.tenantId),
    );
  }

  /**
   * Reintento idempotente: la solicitud ya está COMPLETADA pero el post-commit
   * (señal / evidencia) pudo haber fallado. Si no hay manifiesto, lo reintenta.
   */
  private async retryCompletion(request: { id: string; tenantId: string }, signerId: string) {
    const manifest = await this.prisma.evidenceManifest.findUnique({
      where: { signatureRequestId: request.id, tenantId: request.tenantId },
      select: { id: true },
    });
    if (manifest) return;
    await this.safe('workflow.signalSigned(retry)', () =>
      this.workflow.signalSigned(request.id, signerId, request.tenantId),
    );
    const ok = await this.safe('evidence.generateForRequest(retry)', () =>
      this.evidence.generateForRequest(request.id, request.tenantId),
    );
    if (ok) await this.mail.sendCompleted(request.id).catch(() => undefined);
  }

  /**
   * Devuelve SÓLO {status, signedAt, requestStatus}: ni el PDF firmado ni datos
   * de otros firmantes. Desde el portal público se usa `signFromPublicLink`.
   */
  async signFromPublicLink(
    id: string,
    body: Parameters<SignatureRequestsService['sign']>[1],
    autographImage?: Buffer,
  ): Promise<SignOutcome> {
    const request = await this.getOrThrowUnscoped(id);
    return runWithTenant(request.tenantId, () => this.sign(id, { ...body, channel: 'link' }, autographImage, request.tenantId));
  }

  /**
   * MULTILATERAL, paso 1: el navegador manda su certificado PÚBLICO y recibe el hash que debe firmar en local.
   * Valida lo mismo que la firma (solicitud abierta, firmante pendiente, su turno y documento congelado) antes de
   * dejar que el adaptador toque el servicio remoto. La llave nunca pasa por aquí.
   */
  /**
   * QR del verificador en la copia de ceremonia. Solo si hay `PUBLIC_WEB_URL` y el documento aún no tiene copia
   * (si ya la tiene puede llevar firmas: estampar encima las invalidaría). Un fallo no impide crear la solicitud.
   */
  private async stampVerificationQr(documentId: string, tenantId: string, code: string): Promise<void> {
    const url = verificationUrl(code);
    if (!url) return;
    try {
      const doc = await this.prisma.document.findFirst({
        where: { id: documentId, tenantId },
        select: { objectKey: true, enc: true, filename: true, hash: true, presentedObjectKey: true },
      });
      if (!doc || doc.presentedObjectKey) return;
      const canonical = await this.storage.getObject(doc.objectKey, doc.enc as unknown as EncMeta, tenantId);
      if (createHash('sha256').update(canonical).digest('hex') !== doc.hash) return;
      const qr = await QRCode.toBuffer(url, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: 220 });
      const stamped = await this.stamp.stampVerificationQr(canonical, url, qr);
      const stored = await this.storage.putObject({
        prefix: `presented/${tenantId}`,
        filename: doc.filename,
        bytes: stamped,
        contentType: 'application/pdf',
        tenantId,
      });
      await this.prisma.document.updateMany({
        where: { id: documentId, tenantId, presentedObjectKey: null },
        data: { presentedObjectKey: stored.objectKey, presentedEnc: stored.enc as unknown as object, presentedHash: stored.sha256 },
      });
    } catch (error) {
      this.log.warn(`No se pudo estampar el QR del verificador en ${documentId}: ${(error as Error).message}`);
    }
  }

  /**
   * Candados de verificación por solicitud (ADR-009): OTP e INE. `consume` = gastar el OTP (firma); sin él solo se
   * comprueba (el `begin` de MULTILATERAL no debe inutilizarlo). Devuelve las verificaciones gastadas.
   */
  private async assertVerifications(
    db: Pick<Prisma.TransactionClient, 'signerIdCapture' | 'signerIdentityVerification'>,
    request: IdentityLockRequest & { otpChannel: OtpChannel },
    actorId: string,
    otpVerificationId: string | undefined,
    mode: 'check' | 'consume',
  ): Promise<string[]> {
    const verified: string[] = [];
    verified.push(...(await this.assertIdentityLocks(db, request, actorId)));
    if (request.otpChannel && request.otpChannel !== 'NONE') {
      const scope = { tenantId: request.tenantId, signatureRequestId: request.id, signerId: actorId, otpVerificationId, channel: request.otpChannel };
      if (mode === 'consume') await this.otp.consume(scope);
      else await this.otp.assertUsable(scope);
      verified.push(`OTP:${request.otpChannel}`);
    }
    return verified;
  }

  /**
   * Candados de identidad por solicitud (ADR-009): INE capturada y verificación con proveedor externo aprobada. Los
   * usan la firma, la firma con sesión y el `begin` de MULTILATERAL. Devuelve lo verificado para la evidencia.
   */
  private async assertIdentityLocks(
    db: Pick<Prisma.TransactionClient, 'signerIdCapture' | 'signerIdentityVerification'>,
    request: IdentityLockRequest,
    actorId: string,
  ): Promise<string[]> {
    const scope = { tenantId: request.tenantId, signatureRequestId: request.id, signerId: actorId };
    const verified: string[] = [];
    if (request.requireIdScan) await this.idCapture.assertCaptured(db, scope);
    if (request.requireIneValidation) {
      await this.idv.assertApproved(db, { ...scope, provider: 'VERIFICAMEX' });
      verified.push('INE:VERIFICAMEX');
    }
    if (request.requireLiveness) {
      await this.idv.assertApproved(db, { ...scope, provider: 'VERIFF' });
      verified.push('LIVENESS:VERIFF');
    }
    return verified;
  }

  async beginMultilateral(
    id: string,
    body: MultilateralBeginInput,
    tenantId: string,
  ): Promise<MultilateralBeginResult> {
    const request = await this.prisma.signatureRequest.findUnique({
      where: { id, tenantId },
      include: { ...INCLUDE_SIGNERS, document: true },
    });
    if (!request) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);
    if (CLOSED_REQUEST.includes(request.status)) {
      throw new ConflictException({ error: 'REQUEST_CLOSED', message: 'La solicitud de firma ya está cerrada' });
    }
    if (request.expiresAt && request.expiresAt.getTime() <= Date.now()) {
      throw new GoneException({ error: 'REQUEST_EXPIRED', message: 'La solicitud de firma expiró' });
    }
    const signer = this.resolveActor(request.signers, body.signerId);
    if (!signer) throw new NotFoundException(`Firmante ${body.signerId} no está en la solicitud ${id}`);
    if (signer.status === 'FIRMADO' || signer.status === 'RECHAZADO') {
      throw new ConflictException({ error: 'SIGNER_DONE', message: 'Este firmante ya actuó en la solicitud' });
    }
    if (!request.methods.includes('MULTILATERAL')) {
      throw new BadRequestException('La solicitud no admite la firma avanzada');
    }
    // Su regla debe pedir aún la firma avanzada (y la autógrafa, si la exige, va antes).
    assertSignerCanUse(request, signer, 'MULTILATERAL');
    if (request.order === 'SECUENCIAL') {
      const pendingBefore = request.signers.filter((s) => s.sortOrder < signer.sortOrder).some((s) => s.status === 'PENDIENTE');
      if (pendingBefore) {
        throw new BadRequestException('Todavía hay firmantes anteriores pendientes en el orden secuencial');
      }
    }
    if (!request.document.locked) {
      throw new ConflictException({ error: 'DOCUMENT_NOT_FROZEN', message: 'El documento no está congelado; no se puede firmar' });
    }

    // Mismas exigencias que la firma: sin consentimiento, passkey ni KYC no se toca el servicio remoto.
    await this.ensureConsent(id, body);
    if (body.signingSessionId) {
      // Sesión de firma: comprueba (sin gastar nada) que cubre esta solicitud con passkey y código verificados.
      await this.sessions.authorize({
        signingSessionId: body.signingSessionId,
        tenantId: request.tenantId,
        signerId: body.signerId,
        signatureRequestId: request.id,
        documentHash: request.document.hash,
        needPasskey: request.requirePasskey,
        otpChannel: request.otpChannel,
      });
      await this.assertIdentityLocks(this.prisma, request, body.signerId);
    } else if (request.requirePasskey) {
      if (!body.passkeyAssertionId) {
        throw new ForbiddenException('Esta solicitud exige verificación con passkey antes de firmar');
      }
      // Solo se comprueba: la aserción se gasta al firmar (un `begin` no debe inutilizarla).
      await this.passkeys.assertUsable({
        assertionId: body.passkeyAssertionId,
        tenantId: request.tenantId,
        signatureRequestId: request.id,
        signerId: body.signerId,
      });
    }
    if (!body.signingSessionId) {
      await this.assertVerifications(this.prisma, request, body.signerId, body.otpVerificationId, 'check');
    }

    const begin = (current: typeof request) =>
      this.signing.multilateralBegin({
        signatureRequestId: current.id,
        tenantId: current.tenantId,
        signerId: body.signerId,
        documentId: current.documentId,
        certificatePem: Buffer.from(body.certificate, 'base64').toString('utf8'),
        multilateralProcessId: current.multilateralProcessId ?? undefined,
        // Quienes aún pueden firmar con firma avanzada. El servicio exige un número mayor que cero y cierra aunque
        // falten firmas, así que es una referencia: el cierre lo decide Prestige al terminar la solicitud.
        totalSigners: Math.max(1, current.signers.filter((s) => s.status !== 'RECHAZADO' && allowedMethodsForSigner(current, s).includes('MULTILATERAL')).length),
        // Solo si hay que crear el proceso remoto: la copia presentada (con autógrafas previas) o, si no hay, el canónico.
        loadPdf: () => {
          const presented = current.document.presentedObjectKey;
          return this.storage.getObject(
            presented ?? current.document.objectKey,
            (presented ? current.document.presentedEnc : current.document.enc) as unknown as EncMeta,
            current.document.tenantId,
          );
        },
      });
    if (request.multilateralProcessId) return begin(request);

    // Abrir el proceso remoto congela el PDF que tendrá el servicio. Se hace con el documento bloqueado (el mismo
    // candado que la firma): una autógrafa concurrente o termina antes y entra en la copia, o espera y, al ver el
    // proceso abierto, ya no se permite. El proceso se anota en la solicitud fuera de esta transacción (ledger).
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${request.documentId} AND "tenantId" = ${request.tenantId} FOR UPDATE`;
      const current = await tx.signatureRequest.findUnique({
        where: { id, tenantId },
        include: { ...INCLUDE_SIGNERS, document: true },
      });
      if (!current || CLOSED_REQUEST.includes(current.status)) {
        throw new ConflictException({ error: 'REQUEST_CLOSED', message: 'La solicitud de firma ya está cerrada' });
      }
      assertMultilateralCanStart(current);
      return begin(current);
    }, MULTILATERAL_SIGN_TX_OPTIONS);
  }

  /** Igual que `beginMultilateral`, desde el portal público: el firmante sale del enlace y el tenant de la solicitud. */
  async beginMultilateralFromPublicLink(
    id: string,
    body: MultilateralBeginInput,
  ): Promise<MultilateralBeginResult> {
    const request = await this.getOrThrowUnscoped(id);
    return runWithTenant(request.tenantId, () => this.beginMultilateral(id, body, request.tenantId));
  }

  async sign(
    id: string,
    body: {
      signerId: string;
      method: SignatureMethod;
      biometricSessionId?: string;
      /** Verificación WebAuthn ya resuelta en `/passkey/finish`, pendiente de consumir. */
      passkeyAssertionId?: string;
      /** MULTILATERAL: el PKCS#7 que firmó el navegador, en base64. Puede faltar si la firma ya está registrada. */
      multilateral?: { pkcs7?: string };
      consentAccepted?: boolean;
      /** Candado OTP: verificación resuelta en `.../otp/verify`, pendiente de gastar. */
      otpVerificationId?: string;
      /**
       * Sesión de firma: passkey y código verificados UNA vez para un lote de solicitudes. Sustituye a
       * `passkeyAssertionId` y `otpVerificationId`; no se gasta y sirve para cada documento y cada paso del lote.
       */
      signingSessionId?: string;
      /** SSH: contenido del `.sig` de `ssh-keygen -Y sign`. */
      sshSignature?: string;
      /** VIDEOFIRMA: reto de frase ya verificado. */
      videoChallengeId?: string;
      /** AUTÓGRAFA: trazo dinámico (`prestige-dynsig/v1`). */
      dynamicSignature?: string;
      /** Sesión interna o enlace público (lo pone el servicio, nunca el cliente). */
      channel?: 'session' | 'link';
      /** IP y user-agent REALES de la conexión (los pone el controller, no el cliente). */
      ip?: string;
      userAgent?: string;
    },
    autographImage: Buffer | undefined,
    tenantId: string,
  ): Promise<SignOutcome> {
    const before = await this.getOrThrow(id, tenantId);
    const mine = this.resolveActor(before.signers, body.signerId);
    if (!mine) throw new NotFoundException(`Firmante ${body.signerId} no está en la solicitud ${id}`);

    // Reintento idempotente: nada que firmar, pero si la solicitud quedó
    // COMPLETADA sin evidencia, se reintenta el post-commit.
    if (CLOSED_REQUEST.includes(before.status) || mine.status === 'FIRMADO' || mine.status === 'RECHAZADO') {
      if (before.status === 'COMPLETADA') await this.retryCompletion(before, mine.signerId);
      return this.outcome(before, mine.id);
    }

    if (before.expiresAt && before.expiresAt.getTime() <= Date.now()) {
      await this.expire(before);
      throw new GoneException({ error: 'REQUEST_EXPIRED', message: 'La solicitud de firma expiró' });
    }

    await this.ensureConsent(id, body);

    type Request = Awaited<ReturnType<SignatureRequestsService['getOrThrow']>>;
    type TxResult =
      | { kind: 'noop'; request: Request; signerRowId: string }
      | {
          kind: 'pending';
          request: Request;
          signerRowId: string;
          signed: import('../signing/signer-adapter').SignResult;
        }
      | {
          /** ADR-009 — se cumplió un paso de la regla; al firmante le faltan otros. */
          kind: 'partial';
          request: Request;
          signerRowId: string;
          signed: import('../signing/signer-adapter').SignResult;
          strokeObjectKey?: string;
          onBehalfOf?: string;
          remaining: SignatureMethod[][];
        }
      | {
          kind: 'signed';
          request: Request;
          signerRowId: string;
          signed: import('../signing/signer-adapter').SignResult;
          strokeObjectKey?: string;
          onBehalfOf?: string;
        };

    const result: TxResult = await this.prisma.$transaction(async (tx): Promise<TxResult> => {
      // Serializa las firmas del mismo documento: el PDF presentado se lee,
      // se firma y se reescribe, y no admite dos escritores a la vez.
      await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${before.documentId} AND "tenantId" = ${tenantId} FOR UPDATE`;

      const request = await tx.signatureRequest.findUnique({
        where: { id, tenantId },
        include: { ...INCLUDE_SIGNERS, document: true },
      });
      if (!request) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);
      const noop = (signerRowId: string): TxResult => ({ kind: 'noop', request, signerRowId });

      if (CLOSED_REQUEST.includes(request.status)) return noop(mine.id);
      if (request.expiresAt && request.expiresAt.getTime() <= Date.now()) {
        throw new GoneException({ error: 'REQUEST_EXPIRED', message: 'La solicitud de firma expiró' });
      }

      // El firmante actúa por sí mismo (si no delegó) o como delegado.
      const signer = this.resolveActor(request.signers, body.signerId);
      if (!signer) {
        throw new NotFoundException(`Firmante ${body.signerId} no está en la solicitud ${id}`);
      }
      if (signer.status === 'FIRMADO' || signer.status === 'RECHAZADO') return noop(signer.id);
      const onBehalfOf = signer.signerId !== body.signerId ? signer.signerId : undefined;
      const isReconcileRetry = signer.status === 'PENDIENTE' && Boolean(signer.pendingRef);
      if (isReconcileRetry) {
        // Ya hay una firma asíncrona en curso (2FA/biometría esperando al
        // proveedor). No se vuelve a reclamar ni a invocar al proveedor —
        // signature-reconcile.service la cierra cuando el proveedor responda.
        return noop(signer.id);
      }

      if (!request.methods.includes(body.method)) {
        throw new BadRequestException(
          `Tipo de firma ${body.method} no autorizado para esta solicitud (permitidos: ${request.methods.join(', ')})`,
        );
      }

      // Falla temprano (antes de storage/adaptadores) si el PDF ya lleva firma
      // PAdES y el método estamparía visualmente: reescribirlo la invalidaría.
      const allowedNow = allowedMethodsForRequest(request);
      if (!allowedNow.includes(body.method)) {
        throw new ConflictException({
          error: 'METHOD_NOT_ALLOWED_AFTER_SIGNATURE',
          message:
            `El documento ya tiene firma digital: el método ${body.method} ya no se puede usar. ` +
            `Métodos permitidos ahora: ${allowedNow.join(', ') || 'ninguno'}.`,
          allowedMethods: allowedNow,
        });
      }
      // ADR-009 — el método debe cubrir un paso pendiente de la regla de este firmante (y AUTÓGRAFA antes de DIGITAL).
      assertSignerCanUse(request, signer, body.method);

      // FREEZE obligatorio: sólo se firma sobre un canónico congelado.
      if (!request.document.locked) {
        throw new ConflictException({
          error: 'DOCUMENT_NOT_FROZEN',
          message: 'El documento no está congelado; no se puede firmar',
        });
      }

      const verifiedBy: string[] = [];
      let passkeyConsumed = false;
      let session: SessionAuthorization | undefined;
      if (body.signingSessionId) {
        session = await this.sessions.authorize({
          signingSessionId: body.signingSessionId,
          tenantId: request.tenantId,
          signerId: body.signerId,
          signatureRequestId: request.id,
          documentHash: request.document.hash,
          needPasskey: request.requirePasskey || body.method === 'PASSKEY',
          otpChannel: request.otpChannel,
        });
        // Con el método PASSKEY la passkey ES la firma, no una verificación previa (igual que sin sesión).
        verifiedBy.push(...session.verifiedBy.filter((v) => !(v === 'PASSKEY' && body.method === 'PASSKEY')));
        verifiedBy.push(...(await this.assertIdentityLocks(tx, request, body.signerId)));
      } else if (request.requirePasskey && body.method !== 'PASSKEY') {
        if (!body.passkeyAssertionId) {
          throw new ForbiddenException('Esta solicitud exige verificación con passkey antes de firmar');
        }
        // `consume` usa `this.prisma` (fuera de `tx`): si la solicitud se
        // recarga después y algo más abajo revienta, la aserción queda
        // gastada sin firma aplicada — aceptable, un caso raro que solo
        // obliga a pedir una passkey nueva; no vale la pena pasar `tx` a un
        // servicio de otro módulo solo para este borde.
        await this.passkeys.consume({
          assertionId: body.passkeyAssertionId,
          tenantId: request.tenantId,
          signatureRequestId: request.id,
          // La aserción se emite al actor (usuario o delegado), no al firmante original.
          signerId: body.signerId,
        });
        passkeyConsumed = true;
        verifiedBy.push('PASSKEY');
      }

      if (!session) {
        verifiedBy.push(...(await this.assertVerifications(tx, request, body.signerId, body.otpVerificationId, 'consume')));
      }

      if (request.order === 'SECUENCIAL') {
        const pendingBefore = request.signers
          .filter((s) => s.sortOrder < signer.sortOrder)
          .some((s) => s.status === 'PENDIENTE');
        if (pendingBefore) {
          throw new BadRequestException(
            'Todavía hay firmantes anteriores pendientes en el orden secuencial',
          );
        }
      }

      // Reclamo ATÓMICO del hueco: PENDIENTE → EN_PROCESO. Si otra petición
      // concurrente ya lo tomó (o ya firmó / rechazó), salimos sin re-firmar ni
      // pisar el PDF. La firma se marca FIRMADO sólo si el adaptador NO devuelve
      // `pending` (métodos asíncronos vuelven a PENDIENTE con un `pendingRef`).
      const claim = await tx.signer.updateMany({
        where: { id: signer.id, status: 'PENDIENTE' },
        data: { status: 'EN_PROCESO', usedMethod: body.method },
      });
      if (claim.count === 0) return noop(signer.id);

      // Recuadro de firma: el del firmante en el orden (aunque hoy firme un
      // delegado), o cualquiera del documento.
      const field =
        (await tx.signatureField.findFirst({
          where: {
            tenantId: request.tenantId,
            documentId: request.documentId,
            signerId: signer.signerId,
            type: 'SIGNATURE',
          },
        })) ??
        (await tx.signatureField.findFirst({
          where: { tenantId: request.tenantId, documentId: request.documentId, type: 'SIGNATURE' },
        }));

      // Canónico: SIEMPRE se rehashea contra storage antes de aceptar la firma.
      // La ceremonia firma la copia presentada (o el canónico la primera vez)
      // y escribe el resultado en presented*, nunca encima de objectKey.
      const canonicalPdf = await this.storage.getObject(
        request.document.objectKey,
        request.document.enc as unknown as EncMeta,
        request.document.tenantId,
      );
      const liveCanonical = createHash('sha256').update(canonicalPdf).digest('hex');
      if (liveCanonical !== request.document.hash) {
        throw new ConflictException({
          error: 'HASH_MISMATCH',
          message: 'El PDF congelado no coincide con el objeto en storage',
        });
      }
      const currentPdf = request.document.presentedObjectKey
        ? await this.storage.getObject(
            request.document.presentedObjectKey,
            request.document.presentedEnc as unknown as EncMeta,
            request.document.tenantId,
          )
        : canonicalPdf;

      // ¿Con este paso termina la solicitud? (sin pasos pendientes para él y todos los demás ya firmaron)
      const completedAfter = [...new Set([...(signer.completedMethods ?? []), body.method])];
      const completesRequest =
        !pendingSteps(effectiveRule(signer.methodRule, request.methods), completedAfter).length &&
        request.signers.every((s) => s.id === signer.id || s.status === 'FIRMADO');

      let signed = await this.signing.sign({
        method: body.method,
        signerId: body.signerId,
        signerName: (onBehalfOf ? signer.delegatedToName : signer.name) ?? signer.name ?? undefined,
        documentId: request.documentId,
        documentTitle: request.document.filename,
        tenantId: request.tenantId,
        signatureRequestId: request.id,
        documentHash: request.document.hash,
        pdfBytes: currentPdf,
        signatureImage: autographImage,
        field: field
          ? {
              page: field.page,
              xPct: field.xPct,
              yPct: field.yPct,
              widthPct: field.widthPct,
              heightPct: field.heightPct,
            }
          : undefined,
        biometricSessionId: body.biometricSessionId,
        passkeyAssertionId: body.passkeyAssertionId,
        passkeySessionCredentialId: session?.passkeyCredentialId,
        channel: body.channel ?? 'session',
        sshSignature: body.sshSignature,
        videoChallengeId: body.videoChallengeId,
        dynamicSignature: body.dynamicSignature,
        verifiedBy,
        ...(body.method === 'MULTILATERAL'
          ? {
              // El PKCS#7 lo firmó el navegador; el BFF nunca recibe la llave ni la contraseña.
              multilateral: { pkcs7: body.multilateral?.pkcs7 ? Buffer.from(body.multilateral.pkcs7, 'base64') : undefined },
              // Solo quien termina la solicitud cierra el proceso remoto.
              isLastSigner: completesRequest,
            }
          : {}),
      });
      const processData = signed.multilateralProcessId ? { multilateralProcessId: signed.multilateralProcessId } : {};

      // La solicitud termina con OTRO método y hay proceso de firma avanzada: se cierra ahora para que el PDF final
      // del servicio (con las firmas avanzadas y su constancia) sea el documento firmado. Los métodos que tocan el
      // PDF ya no se permiten con el proceso abierto, así que este firmante no trae PDF propio que se pierda.
      if (completesRequest && body.method !== 'MULTILATERAL' && !signed.pending && request.multilateralProcessId) {
        const processId = request.multilateralProcessId;
        const closed = await this.signing.multilateralClose(processId, request.id, request.tenantId);
        if (!closed) {
          signed = {
            ...signed,
            pending: true,
            pendingRef: `${MULTILATERAL_CLOSE_PREFIX}${processId}`,
            detail: 'Firma aplicada; falta el PDF final del servicio de firma avanzada',
          };
        } else if (!('skipped' in closed)) {
          signed = { ...signed, signedPdf: closed.signedPdf, proofs: [...(signed.proofs ?? []), ...closed.proofs] };
        }
      }

      // Pruebas de ceremonia para el manifiesto, en la MISMA transacción: si la firma hace rollback, no quedan.
      const proofScope = { tenantId: request.tenantId, signatureRequestId: request.id, signerId: body.signerId };
      if (session) {
        // Sesión de firma: la prueba de passkey lleva el lote completo; el OTP, cuándo se verificó y para qué sesión.
        for (const proof of session.proofs) {
          await this.proofs.record(tx, { ...proofScope, kind: proof.kind, data: { ...proof.data, method: body.method } });
        }
      } else if ((passkeyConsumed || body.method === 'PASSKEY') && body.passkeyAssertionId) {
        const passkeyProof = await this.passkeys.documentBoundProof({ assertionId: body.passkeyAssertionId, tenantId: request.tenantId });
        if (passkeyProof) {
          await this.proofs.record(tx, { ...proofScope, kind: 'PASSKEY_DOCUMENT_BOUND', data: { ...passkeyProof, method: body.method } });
        }
      }
      for (const v of session ? [] : verifiedBy.filter((x) => x.startsWith('OTP:'))) {
        await this.proofs.record(tx, { ...proofScope, kind: 'OTP', data: { channel: v.slice(4), method: body.method, at: new Date().toISOString() } });
      }
      for (const proof of signed.proofs ?? []) {
        await this.proofs.record(tx, { ...proofScope, ...proof });
      }

      // Fase B — firma asíncrona: el adaptador la inició pero falta la
      // confirmación del proveedor (2FA / biometría). Volvemos a PENDIENTE con
      // un `pendingRef` para que el reconciliador la cierre luego.
      if (signed.pending) {
        await tx.signer.update({
          where: { id: signer.id },
          data: {
            status: 'PENDIENTE',
            usedMethod: body.method,
            pendingRef: signed.pendingRef ?? `pending-${signer.id}`,
            pendingSince: new Date(),
            // Solo falta el cierre remoto: su paso ya quedó hecho.
            ...(signed.pendingRef?.startsWith(MULTILATERAL_CLOSE_PREFIX) ? { completedMethods: completedAfter } : {}),
          },
        });
        const stillPending = await tx.signatureRequest.update({
          where: { id, tenantId },
          data: { status: 'EN_FIRMA', ...processData },
          include: INCLUDE_SIGNERS,
        });
        return { kind: 'pending', request: stillPending, signerRowId: signer.id, signed };
      }

      // La firma incrustada (PAdES / autógrafa) es una copia. El canónico
      // (`objectKey` + `hash`) no se toca: es el PDF congelado.
      let strokeObjectKey: string | undefined;
      if (autographImage?.length) {
        const stroke = await this.storage.putObject({
          prefix: `evidence/${request.document.tenantId}`,
          filename: `${signer.id}-stroke.png`,
          bytes: autographImage,
          contentType: 'image/png',
          tenantId: request.document.tenantId,
        });
        strokeObjectKey = stroke.objectKey;
      }
      if (signed.signedPdf?.length) {
        const stored = await this.storage.putObject({
          prefix: `presented/${request.document.tenantId}`,
          filename: request.document.filename,
          bytes: signed.signedPdf,
          contentType: 'application/pdf',
          tenantId: request.document.tenantId,
        });
        await tx.document.update({
          where: { id: request.documentId, tenantId: request.tenantId },
          data: {
            presentedObjectKey: stored.objectKey,
            presentedEnc: stored.enc as unknown as object,
            presentedHash: stored.sha256,
          },
        });
      }

      // ADR-009 — avance de la regla: si faltan pasos, el firmante vuelve a PENDIENTE con el método anotado.
      const completed = [...new Set([...(signer.completedMethods ?? []), body.method])];
      const remaining = pendingSteps(effectiveRule(signer.methodRule, request.methods), completed);
      if (remaining.length) {
        await tx.signer.update({
          where: { id: signer.id },
          data: { status: 'PENDIENTE', usedMethod: body.method, completedMethods: completed, pendingRef: null, pendingSince: null },
        });
        const partial = await tx.signatureRequest.update({
          where: { id, tenantId },
          data: { status: 'EN_FIRMA', ...processData },
          include: INCLUDE_SIGNERS,
        });
        return { kind: 'partial', request: partial, signerRowId: signer.id, signed, strokeObjectKey, onBehalfOf, remaining };
      }

      // Firma concluida: EN_PROCESO → FIRMADO (limpia el pendiente si lo había).
      await tx.signer.update({
        where: { id: signer.id },
        data: {
          status: 'FIRMADO',
          signedAt: new Date(),
          usedMethod: body.method,
          completedMethods: completed,
          pendingRef: null,
          pendingSince: null,
        },
      });

      // allSigned se calcula DENTRO de la tx releyendo a TODOS los firmantes
      // tras el update (no con el snapshot del inicio).
      const signersNow = await tx.signer.findMany({ where: { signatureRequestId: id } });
      const allSigned = signersNow.every((s) => s.status === 'FIRMADO');

      const updated = await tx.signatureRequest.update({
        where: { id, tenantId },
        data: { status: allSigned ? 'COMPLETADA' : 'EN_FIRMA', ...processData },
        include: INCLUDE_SIGNERS,
      });
      return { kind: 'signed', request: updated, signerRowId: signer.id, signed, strokeObjectKey, onBehalfOf };
    }, body.method === 'MULTILATERAL' ? MULTILATERAL_SIGN_TX_OPTIONS : SIGN_TX_OPTIONS);

    const request = result.request;
    if (result.kind === 'noop') return this.outcome(request, result.signerRowId);

    // Fase B — firma asíncrona iniciada: audita y espera al reconciliador.
    if (result.kind === 'pending') {
      const sr = result.signed;
      await this.collab.audit({
        signatureRequestId: request.id,
        documentId: request.documentId,
        actorId: body.signerId,
        action: 'SIGNATURE_PENDING',
        payload: { method: body.method, provider: sr.provider, pendingRef: sr.pendingRef, detail: sr.detail },
      });
      if (request.requestedBy && request.requestedBy !== body.signerId) {
        await this.collab.notify(
          request.requestedBy,
          `${body.signerId} inició su firma`,
          `Firma ${body.method} en curso; falta la confirmación del proveedor.`,
          `/documents/${request.documentId}`,
          request.tenantId,
        );
      }
      return this.outcome(request, result.signerRowId);
    }

    // ADR-009 — paso intermedio: queda en la cadena de auditoría; el turno, el sello por evento y el flujo esperan
    // a que el firmante complete su regla.
    if (result.kind === 'partial') {
      const step = result.signed;
      const stepSigner = request.signers.find((s) => s.id === result.signerRowId);
      await this.collab.audit({
        signatureRequestId: request.id,
        documentId: request.documentId,
        actorId: body.signerId,
        actorName: stepSigner?.name ?? undefined,
        action: 'SIGNATURE_STEP_APPLIED',
        payload: {
          method: body.method,
          onBehalfOf: result.onBehalfOf,
          algorithm: step.algorithm,
          provider: step.provider,
          signatureHash: step.signatureHash,
          certificate: step.certificate,
          strokeObjectKey: result.strokeObjectKey,
          remainingSteps: result.remaining,
        },
      });
      this.realtime.notifyDocumentEvent(request.documentId, {
        type: 'SIGNATURE_APPLIED',
        actorId: body.signerId,
        actorName: stepSigner?.name ?? undefined,
        at: new Date().toISOString(),
      });
      return this.outcome(request, result.signerRowId);
    }

    const now = new Date().toISOString();
    const filledSigner = request.signers.find((s) => s.id === result.signerRowId);
    const onBehalfOf = result.onBehalfOf;
    const effectiveSignerId = onBehalfOf ?? body.signerId;
    const signerName =
      (onBehalfOf ? filledSigner?.delegatedToName : filledSigner?.name) ?? filledSigner?.name ?? undefined;
    this.realtime.notifyDocumentEvent(request.documentId, {
      type: 'SIGNATURE_APPLIED',
      actorId: body.signerId,
      actorName: signerName,
      at: now,
    });
    const sr = result.signed;

    // Fase B — sello de tiempo RFC 3161 POR EVENTO sobre el hash de esta firma (además del sello del paquete).
    const eventTimestamp = await this.stampSignatureEvent(request.id, effectiveSignerId, sr.signatureHash);

    await this.collab.audit({
      signatureRequestId: request.id,
      documentId: request.documentId,
      actorId: body.signerId,
      actorName: signerName,
      action: 'SIGNATURE_APPLIED',
      payload: {
        method: body.method,
        onBehalfOf,
        algorithm: sr.algorithm,
        provider: sr.provider,
        signatureHash: sr.signatureHash,
        certificate: sr.certificate,
        ...(sr.revocation ? { revocation: sr.revocation } : {}),
        multilateralProcessId: sr.multilateralProcessId,
        eventTimestamp,
        strokeObjectKey: result.strokeObjectKey,
      },
    });

    // La señal al workflow (que puede disparar el sellado) va DESPUÉS de que
    // el evento SIGNATURE_APPLIED con su sello por evento esté persistido. La
    // firma ya está commiteada: si la señal falla se registra y el reintento
    // del firmante (alreadySigned + COMPLETADA sin evidencia) la repite.
    await this.safe('workflow.signalSigned', () => this.workflow.signalSigned(request.id, effectiveSignerId, request.tenantId));

    if (request.requestedBy && request.requestedBy !== body.signerId) {
      await this.collab.notify(
        request.requestedBy,
        `${signerName ?? body.signerId} firmó`,
        `Método ${body.method}. Estado: ${request.status}.`,
        `/documents/${request.documentId}`,
        request.tenantId,
      );
    }
    if (request.status === 'EN_FIRMA' && request.order === 'SECUENCIAL') {
      await this.notifyNextInSequence(request).catch(() => undefined);
    }
    if (request.status === 'COMPLETADA') {
      this.realtime.notifyDocumentEvent(request.documentId, {
        type: 'REQUEST_COMPLETED',
        actorId: body.signerId,
        actorName: signerName,
        at: now,
      });
      const ok = await this.safe('evidence.generateForRequest', () =>
        this.evidence.generateForRequest(request.id, request.tenantId),
      );
      if (ok) await this.mail.sendCompleted(request.id).catch(() => undefined);
    }

    return this.outcome(request, result.signerRowId);
  }

  /**
   * Sello de tiempo RFC 3161 POR EVENTO sobre el hash de una firma ya aplicada. Best-effort: un fallo de la TSA no
   * bloquea la firma (el sello del paquete sigue vigente). Lo usan la firma síncrona y el cierre de una asíncrona.
   */
  private async stampSignatureEvent(
    signatureRequestId: string,
    signerId: string,
    signatureHash: string | undefined,
  ): Promise<{ provider: string; tokenHash: string; issuedAt: string } | undefined> {
    if (!signatureHash || !/^[0-9a-f]{64}$/i.test(signatureHash)) return undefined;
    try {
      const ts = await requestTimestamp(Buffer.from(signatureHash, 'hex'));
      if (!ts) return undefined;
      const tokenHash = createHash('sha256').update(ts.token).digest('hex');
      const issuedAt = new Date(ts.info.genTime);
      const token = ts.token.toString('base64');
      await this.prisma.signatureEventTimestamp.upsert({
        where: { signatureRequestId_signerId: { signatureRequestId, signerId } },
        create: { signatureRequestId, signerId, signedHash: signatureHash, provider: ts.tsaUrl, tokenHash, token, issuedAt },
        update: { signedHash: signatureHash, provider: ts.tsaUrl, tokenHash, token, issuedAt },
      });
      return { provider: ts.tsaUrl, tokenHash, issuedAt: issuedAt.toISOString() };
    } catch (error) {
      this.log.warn(`Sin sello por evento para ${signatureRequestId}/${signerId}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /**
   * Fase B — cierra una firma que quedó `pending` cuando el proveedor asíncrono
   * confirma (o rechaza). Idempotente: si el firmante ya no está pendiente, no
   * hace nada.
   */
  async finalizePending(
    signatureRequestId: string,
    signerId: string,
    r: { status: 'completed' | 'failed'; signatureHash?: string; signedPdf?: Buffer; reason?: string; proofs?: SignProof[] },
    tenantId: string,
  ) {
    const request = await this.prisma.signatureRequest.findUnique({
      where: { id: signatureRequestId, tenantId },
      include: { ...INCLUDE_SIGNERS, document: true },
    });
    if (!request || CLOSED_REQUEST.includes(request.status)) return;
    const signer = request.signers.find(
      (s) => (s.signerId === signerId || s.delegatedTo === signerId) && s.status === 'PENDIENTE' && s.pendingRef,
    );
    if (!signer) return;

    if (r.status === 'failed') {
      await this.prisma.$transaction(async (tx) => {
        await tx.signer.update({
          where: { id: signer.id },
          data: { status: 'RECHAZADO', pendingRef: null, pendingSince: null },
        });
        await tx.signatureRequest.updateMany({
          where: { id: signatureRequestId, tenantId, status: { in: OPEN_REQUEST } },
          data: { status: 'RECHAZADA' },
        });
      });
      await this.safe('workflow.signalRejected(reconcile)', () =>
        this.workflow.signalRejected(signatureRequestId, signer.signerId, request.tenantId),
      );
      await this.collab.audit({
        signatureRequestId,
        documentId: request.documentId,
        actorId: signer.signerId,
        action: 'SIGNATURE_FAILED',
        payload: { reason: r.reason, reconciled: true },
      });
      return;
    }

    // Una firma asíncrona (biometría) que termina la solicitud con proceso de firma avanzada abierto: el documento
    // firmado es el PDF final del servicio. Si todavía no lo entrega, el firmante sigue pendiente y el reconciliador
    // lo reintenta en la siguiente vuelta (la consulta al proveedor es repetible).
    const pendingRef = signer.pendingRef ?? '';
    const remoteRef = pendingRef === request.multilateralProcessId || pendingRef.startsWith(MULTILATERAL_CLOSE_PREFIX);
    if (request.multilateralProcessId && !remoteRef && request.signers.every((s) => s.id === signer.id || s.status === 'FIRMADO')) {
      const closed = await this.signing.multilateralClose(request.multilateralProcessId, request.id, request.tenantId);
      if (!closed) {
        this.log.warn(`Solicitud ${request.id}: el servicio de firma avanzada aún no entrega el PDF final; se reintenta`);
        return;
      }
      if (!('skipped' in closed)) r = { ...r, signedPdf: closed.signedPdf, proofs: [...(r.proofs ?? []), ...closed.proofs] };
    }

    // completed
    const signatureHash = r.signatureHash ?? request.document.hash;
    const completed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${request.documentId} AND "tenantId" = ${request.tenantId} FOR UPDATE`;
      if (r.signedPdf?.length) {
        const stored = await this.storage.putObject({
          prefix: `presented/${request.document.tenantId}`,
          filename: request.document.filename,
          bytes: r.signedPdf,
          contentType: 'application/pdf',
          tenantId: request.document.tenantId,
        });
        await tx.document.update({
          where: { id: request.documentId, tenantId: request.tenantId },
          data: {
            presentedObjectKey: stored.objectKey,
            presentedEnc: stored.enc as unknown as object,
            presentedHash: stored.sha256,
          },
        });
      }
      await tx.signer.update({
        where: { id: signer.id },
        data: { status: 'FIRMADO', signedAt: new Date(), pendingRef: null, pendingSince: null },
      });
      for (const proof of r.proofs ?? []) {
        await this.proofs.record(tx, { tenantId: request.tenantId, signatureRequestId, signerId: signer.signerId, ...proof });
      }
      const signersNow = await tx.signer.findMany({ where: { signatureRequestId } });
      const allSigned = signersNow.every((s) => s.status === 'FIRMADO');
      return tx.signatureRequest.update({
        where: { id: signatureRequestId, tenantId },
        data: { status: allSigned ? 'COMPLETADA' : 'EN_FIRMA' },
        include: INCLUDE_SIGNERS,
      });
    }, SIGN_TX_OPTIONS);

    // Mismo sello por evento que la firma síncrona: sin él, una biometría asíncrona quedaba sin sello propio.
    const eventTimestamp = await this.stampSignatureEvent(signatureRequestId, signer.signerId, signatureHash);
    await this.collab.audit({
      signatureRequestId,
      documentId: request.documentId,
      actorId: signer.signerId,
      actorName: signer.name ?? undefined,
      action: 'SIGNATURE_APPLIED',
      payload: { method: signer.usedMethod, signatureHash, eventTimestamp, reconciled: true },
    });
    await this.safe('workflow.signalSigned(reconcile)', () =>
      this.workflow.signalSigned(signatureRequestId, signer.signerId, request.tenantId),
    );
    if (completed.status === 'COMPLETADA') {
      const ok = await this.safe('evidence.generateForRequest(reconcile)', () =>
        this.evidence.generateForRequest(signatureRequestId, request.tenantId),
      );
      if (ok) await this.mail.sendCompleted(signatureRequestId).catch(() => undefined);
    }
  }

  /** Firmantes con una firma asíncrona a la espera (para el reconciliador). */
  pendingSignatures(olderThanSeconds = 20) {
    const cutoff = new Date(Date.now() - olderThanSeconds * 1000);
    // Barrido de la plataforma (todos los tenants); cada firmante se procesa después en el tenant de su solicitud.
    return runAsSystem('Reconciliador: firmas asíncronas pendientes de todos los tenants', () =>
      this.prisma.signer.findMany({
        where: { status: 'PENDIENTE', pendingRef: { not: null }, pendingSince: { lt: cutoff } },
        include: { signatureRequest: { include: { document: true } } },
        take: 50,
      }),
    );
  }

  /**
   * Solicitudes COMPLETADAS sin expediente (manifiesto): típicamente «pendientes de sello» porque la TSA de SeguriData
   * (SNotary) no respondió o aún no está configurada. Las más antiguas primero, de todos los tenants.
   */
  completedWithoutEvidence(limit = 20) {
    return runAsSystem('Reconciliador: solicitudes completadas pendientes de sello de todos los tenants', () =>
      this.prisma.signatureRequest.findMany({
        where: { status: 'COMPLETADA', evidenceManifest: { is: null } },
        select: { id: true, tenantId: true, signers: { select: { signedAt: true } } },
        orderBy: { createdAt: 'asc' },
        take: limit,
      }),
    );
  }

  /**
   * Reintenta el expediente (con su sello de tiempo) de las solicitudes completadas que no lo tienen. Idempotente:
   * `generateForRequest` no regenera un manifiesto existente. Al obtenerlo se manda el correo de «completado».
   */
  async retryMissingEvidence(limit = 20): Promise<{ checked: number; sealed: number }> {
    const due = await this.completedWithoutEvidence(limit);
    let sealed = 0;
    for (const request of due) {
      try {
        await runWithTenant(request.tenantId, () => this.evidence.generateForRequest(request.id, request.tenantId));
        sealed += 1;
        // El aviso de «completado» se debía desde que se firmó; si fue hace más de una semana ya no se manda.
        const lastSigned = Math.max(0, ...request.signers.map((x) => x.signedAt?.getTime() ?? 0));
        if (Date.now() - lastSigned < MAIL_LATE_LIMIT_MS) await this.mail.sendCompleted(request.id).catch(() => undefined);
      } catch (error) {
        // Sigue pendiente de sello; se reintenta en el siguiente ciclo. Basta con un aviso por ciclo.
        this.log.warn(`Expediente pendiente de sello ${request.id}: ${(error as Error).message}`);
        if (/sello de tiempo/i.test((error as Error).message)) break; // la TSA no responde: no insistir en este ciclo
      }
    }
    return { checked: due.length, sealed };
  }

  /** Portal público por token: el tenant sale de la solicitud ligada al enlace. */
  async rejectFromPublicLink(id: string, body: { signerId: string; reason?: string }) {
    const request = await this.getOrThrowUnscoped(id);
    return runWithTenant(request.tenantId, () => this.reject(id, body, request.tenantId));
  }

  /**
   * Rechazo por el propio firmante (o su delegado vigente). Sólo si su fila está
   * PENDIENTE/EN_PROCESO (nunca tras firmar) y, en orden SECUENCIAL, cuando ya
   * le toca el turno. El cambio de estado es atómico.
   */
  async reject(id: string, body: { signerId: string; reason?: string }, tenantId: string) {
    const request = await this.getOrThrow(id, tenantId);
    if (CLOSED_REQUEST.includes(request.status)) return request;

    const candidates = actingCandidates(request.signers, body.signerId);
    if (candidates.length === 0) {
      throw new ForbiddenException(
        request.signers.some((s) => s.signerId === body.signerId && s.delegatedTo)
          ? 'Delegaste esta firma: ya no puedes actuar sobre ella'
          : 'No eres firmante de esta solicitud',
      );
    }
    const signer = pickSigner(candidates) as (typeof candidates)[number];
    if (!(OPEN_SIGNER as string[]).includes(signer.status)) {
      if (signer.status === 'FIRMADO') {
        throw new ConflictException('Ya firmaste esta solicitud: no puedes rechazarla');
      }
      return request; // ya RECHAZADO
    }
    if (request.order === 'SECUENCIAL') {
      const pendingBefore = request.signers.some(
        (s) => s.sortOrder < signer.sortOrder && (OPEN_SIGNER as string[]).includes(s.status),
      );
      if (pendingBefore) {
        throw new BadRequestException(
          'Todavía hay firmantes anteriores pendientes en el orden secuencial',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.signer.updateMany({
        where: { id: signer.id, status: { in: OPEN_SIGNER } },
        data: { status: 'RECHAZADO', pendingRef: null, pendingSince: null },
      });
      if (claimed.count === 0) {
        throw new ConflictException('La firma ya no está pendiente (se firmó o rechazó en paralelo)');
      }
      await tx.signatureRequest.updateMany({
        where: { id, tenantId, status: { in: OPEN_REQUEST } },
        data: { status: 'RECHAZADA' },
      });
      return tx.signatureRequest.findFirst({ where: { id, tenantId }, include: INCLUDE_SIGNERS });
    }, SIGN_TX_OPTIONS);
    if (!updated) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);

    await this.safe('workflow.signalRejected', () => this.workflow.signalRejected(id, body.signerId, tenantId));
    await this.collab.audit({
      signatureRequestId: id,
      documentId: updated.documentId,
      actorId: body.signerId,
      action: 'REQUEST_REJECTED',
      payload: { reason: body.reason },
    });
    return updated;
  }

  /**
   * Cancela la solicitud (sólo emisor/admin, lo impone el controller). Cierra
   * también a los firmantes abiertos para no dejar PENDIENTE/EN_PROCESO huérfanos
   * (el reconciliador los seguiría consultando) y deja rastro de auditoría.
   */
  async cancel(id: string, body: { actorId?: string }, tenantId: string) {
    const request = await this.getOrThrow(id, tenantId);
    if (CLOSED_REQUEST.includes(request.status)) return request;
    const actor = body.actorId ?? request.requestedBy ?? 'system';

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.signer.updateMany({
        where: { signatureRequestId: id, status: { in: OPEN_SIGNER } },
        data: { status: 'RECHAZADO', pendingRef: null, pendingSince: null },
      });
      await tx.signatureRequest.updateMany({
        where: { id, tenantId, status: { in: OPEN_REQUEST } },
        data: { status: 'RECHAZADA' },
      });
      return tx.signatureRequest.findFirst({ where: { id, tenantId }, include: INCLUDE_SIGNERS });
    }, SIGN_TX_OPTIONS);
    if (!updated) throw new NotFoundException(`Solicitud de firma ${id} no encontrada`);

    await this.collab.audit({
      signatureRequestId: id,
      documentId: updated.documentId,
      actorId: actor,
      action: 'REQUEST_CANCELLED',
      payload: {
        previousStatus: request.status,
        cancelledSigners: request.signers
          .filter((s) => (OPEN_SIGNER as string[]).includes(s.status))
          .map((s) => s.signerId),
      },
    });
    await this.safe('workflow.cancelRun', () => this.workflow.cancelRun(id, tenantId));
    await this.safe('workflow.signalRejected(cancel)', () => this.workflow.signalRejected(id, actor, tenantId));
    return updated;
  }

  /**
   * Delegación: el destinatario debe ser miembro ACTIVO del mismo tenant (se
   * canoniza a su `userId`). Tras delegar, el firmante original ya no puede
   * firmar ni rechazar esa fila: sólo el delegado.
   */
  async delegate(
    id: string,
    body: { fromSignerId: string; toSignerId: string; toName?: string; reason?: string; auto?: boolean },
    tenantId: string,
  ) {
    const request = await this.getOrThrow(id, tenantId);
    if (CLOSED_REQUEST.includes(request.status)) {
      throw new ConflictException('La solicitud ya está cerrada');
    }
    const signer = this.resolveActor(request.signers, body.fromSignerId);
    if (!signer) throw new NotFoundException('Firmante no encontrado');
    if (signer.status !== 'PENDIENTE') {
      throw new BadRequestException('Solo se puede delegar una firma pendiente');
    }
    if (body.toSignerId === body.fromSignerId) {
      throw new BadRequestException('No puedes delegarte una firma a ti mismo');
    }
    // `TenantMembership.tenantId` guarda el uuid; `tenantId` llega como slug (o uuid).
    const tenantUuid = await this.tenantIds.toId(tenantId);
    const member = tenantUuid
      ? await this.prisma.tenantMembership.findFirst({
          where: {
            tenantId: tenantUuid,
            active: true,
            OR: [{ userId: body.toSignerId }, { email: { equals: body.toSignerId, mode: 'insensitive' } }],
          },
          select: { userId: true, name: true },
        })
      : null;
    if (!member) {
      throw new BadRequestException('El destinatario no es un miembro activo de tu organización');
    }
    const toSignerId = member.userId;
    if (toSignerId === body.fromSignerId || toSignerId === signer.signerId) {
      throw new BadRequestException('No puedes delegarte una firma a ti mismo');
    }
    const toName = body.toName ?? member.name ?? undefined;

    const claimed = await this.prisma.signer.updateMany({
      where: { id: signer.id, status: 'PENDIENTE' },
      data: { delegatedTo: toSignerId, delegatedToName: toName },
    });
    if (claimed.count === 0) {
      throw new ConflictException('La firma ya no está pendiente');
    }
    // Las tareas humanas abiertas pasan a la bandeja del delegado.
    await this.workflow.reassignForDelegation(id, body.fromSignerId, toSignerId, tenantId);
    await this.collab.audit({
      signatureRequestId: id,
      documentId: request.documentId,
      actorId: body.auto ? 'system' : body.fromSignerId,
      action: 'DELEGATED',
      payload: {
        fromSignerId: body.fromSignerId,
        toSignerId,
        toName,
        reason: body.reason,
        auto: Boolean(body.auto),
      },
    });
    await this.collab.notify(
      toSignerId,
      'Te delegaron una firma',
      `${signer.name ?? body.fromSignerId} te delegó un documento.`,
      `/documents/${request.documentId}`,
      request.tenantId,
    );
    return this.getOrThrow(id, tenantId);
  }

  /**
   * M07 — al crear la solicitud, fija en `Signer.delegatedTo` la delegación de
   * cada firmante con una regla «fuera de oficina» vigente. Las tareas humanas
   * (WorkflowService.seedTasks) se siembran luego ya a nombre del suplente.
   */
  private async applyOutOfOffice(
    requestId: string,
    documentId: string,
    signers: { signerId: string; name?: string | null }[],
    tenantId: string,
  ) {
    if (signers.length === 0) return;
    const now = new Date();
    const rules = await this.prisma.outOfOffice.findMany({
      where: {
        tenantId,
        userId: { in: signers.map((s) => s.signerId) },
        since: { lte: now },
        OR: [{ until: null }, { until: { gt: now } }],
      },
    });
    for (const rule of rules) {
      if (rule.delegateId === rule.userId) continue;
      await this.prisma.signer.updateMany({
        where: { signatureRequestId: requestId, signerId: rule.userId, status: 'PENDIENTE' },
        data: { delegatedTo: rule.delegateId, delegatedToName: rule.delegateName },
      });
      await this.collab.audit({
        signatureRequestId: requestId,
        documentId,
        actorId: 'system',
        action: 'DELEGATED',
        payload: {
          fromSignerId: rule.userId,
          toSignerId: rule.delegateId,
          toName: rule.delegateName,
          reason: rule.reason,
          auto: true,
        },
      });
      await this.collab.notify(
        rule.delegateId,
        'Te delegaron una firma',
        `${signers.find((s) => s.signerId === rule.userId)?.name ?? rule.userId} está fuera de oficina y te delegó un documento.`,
        `/documents/${documentId}`,
        tenantId,
      );
    }
  }
}

/**
 * El certificado de un solo uso solo se emite tras validar al firmante en el mismo paso: la solicitud (o la
 * plantilla) que lo autoriza debe exigir OTP o passkey.
 */
export function assertOneTimeCertVerified(methods: SignatureMethod[], otpChannel: OtpChannel, requirePasskey: boolean): void {
  if (methods.includes('CERTIFICADO_UNICO') && otpChannel === 'NONE' && !requirePasskey) {
    throw new BadRequestException({
      error: 'ONE_TIME_CERT_NEEDS_VERIFICATION',
      message: 'El certificado de un solo uso exige validar al firmante: activa el código (correo o app) o la passkey',
    });
  }
}
