import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { OtpChannel, SigningSession } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { PrismaService } from '../prisma/prisma.service';
import { stepUpRequired, type StepUpState } from '../auth/step-up.decorator';
import { CollaborationService } from '../collaboration/collaboration.service';
import { PasskeyCeremonyService } from '../webauthn/passkey-ceremony.service';
import { OtpService } from '../ceremony/otp.service';
import { TotpEnrollmentService } from '../ceremony/totp-enrollment.service';
import { IdCaptureService } from '../ceremony/id-capture.service';
import { sessionManifestHash, type SessionItem } from '../ceremony/passkey-proof';

/** Lo que dura una sesión de firma desde que se abre (minutos). `SIGNING_SESSION_MINUTES`, entre 5 y 120; 30 por omisión. */
export function signingSessionTtlMs(): number {
  const raw = Number(process.env.SIGNING_SESSION_MINUTES ?? 30);
  const minutes = Number.isFinite(raw) ? Math.min(120, Math.max(5, Math.round(raw))) : 30;
  return minutes * 60_000;
}

/** Documentos por sesión: suficiente para un expediente grande sin dejar pasar listas abusivas. */
export const SIGNING_SESSION_MAX_ITEMS = 50;

const OPEN_REQUEST = ['PENDIENTE', 'EN_FIRMA'];

export interface SessionDocument extends SessionItem {
  documentId: string;
  filename: string;
}

/** Fila de la sesión → lista de documentos (el JSON se escribió aquí mismo; se valida la forma por si acaso). */
function itemsOf(session: Pick<SigningSession, 'items'>): SessionDocument[] {
  const raw = Array.isArray(session.items) ? (session.items as unknown[]) : [];
  return raw.filter(
    (i): i is SessionDocument =>
      typeof i === 'object' && i !== null && typeof (i as SessionDocument).signatureRequestId === 'string' && typeof (i as SessionDocument).documentHash === 'string',
  );
}

/** El firmante actuante de una solicitud: él mismo si no delegó, o su delegado. */
function actingSigner<T extends { signerId: string; delegatedTo: string | null }>(signers: T[], actorId: string): T | undefined {
  return signers.find((s) => (s.delegatedTo ? s.delegatedTo === actorId : s.signerId === actorId));
}

/** Lo que `sign()` necesita para aceptar una firma con la sesión y dejar la evidencia. */
export interface SessionAuthorization {
  verifiedBy: string[];
  /** Credencial de la passkey de la sesión (si se verificó). */
  passkeyCredentialId?: string;
  proofs: { kind: 'PASSKEY_SESSION_BOUND' | 'OTP'; data: Record<string, unknown> }[];
}

/**
 * Sesión de firma: el firmante verifica passkey y código UNA vez para un lote fijo de solicitudes (1..N) y firma
 * cada documento —y cada paso de su regla Y/O— sin repetir la autenticación mientras la sesión esté vigente.
 *
 *  - El lote se fija al abrir: solicitud + hash del PDF congelado de cada documento, amarrados en `manifestHash`.
 *  - Passkey: una aserción cuyo challenge sale del manifiesto (`prestige-signing-session/v1|manifestHash|nonce`).
 *    Cada expediente guarda la lista completa y la aserción cruda: se comprueba sin el BFF que ESE documento estaba
 *    en el lote que la persona aprobó con su passkey.
 *  - Código (correo o app): uno por sesión, vale para todo el lote mientras la sesión esté vigente.
 *  - INE: se captura una vez y se guarda cifrada en cada solicitud del lote que la exige.
 *  - Todo queda atado a tenant + firmante actuante + lote; nada de eso se puede cambiar después.
 */
@Injectable()
export class SigningSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passkeys: PasskeyCeremonyService,
    private readonly otp: OtpService,
    private readonly totp: TotpEnrollmentService,
    private readonly idCapture: IdCaptureService,
    private readonly collab: CollaborationService,
  ) {}

  async open(p: { tenantId: string; signerId: string; signatureRequestIds: string[]; stepUp?: StepUpState }) {
    const ids = [...new Set(p.signatureRequestIds.map((x) => x.trim()).filter(Boolean))];
    if (ids.length === 0) throw new BadRequestException('Elige al menos un documento para firmar');
    if (ids.length > SIGNING_SESSION_MAX_ITEMS) {
      throw new BadRequestException(`Se pueden firmar hasta ${SIGNING_SESSION_MAX_ITEMS} documentos juntos`);
    }
    const requests = await this.prisma.signatureRequest.findMany({
      where: { id: { in: ids }, tenantId: p.tenantId },
      include: { signers: true, document: { select: { id: true, hash: true, filename: true, locked: true } } },
    });
    if (requests.length !== ids.length) throw new NotFoundException('Alguna solicitud de firma no existe');

    const now = Date.now();
    for (const r of requests) {
      const name = r.document.filename;
      if (!OPEN_REQUEST.includes(r.status)) throw new ConflictException({ error: 'REQUEST_CLOSED', message: `«${name}» ya no admite firmas` });
      if (r.expiresAt && r.expiresAt.getTime() <= now) throw new GoneException({ error: 'REQUEST_EXPIRED', message: `La solicitud de «${name}» expiró` });
      if (!r.document.locked) throw new ConflictException({ error: 'DOCUMENT_NOT_FROZEN', message: `«${name}» no está congelado; no se puede firmar` });
      const signer = actingSigner(r.signers, p.signerId);
      if (!signer) throw new ForbiddenException(`No eres firmante de «${name}»`);
      if (signer.status !== 'PENDIENTE') throw new ConflictException({ error: 'SIGNER_DONE', message: `Ya actuaste en «${name}»` });
      if (r.order === 'SECUENCIAL' && r.signers.some((s) => s.sortOrder < signer.sortOrder && s.status === 'PENDIENTE')) {
        throw new ConflictException({ error: 'NOT_YOUR_TURN', message: `Aún no es tu turno de firmar «${name}»` });
      }
    }

    const items: SessionDocument[] = requests
      .map((r) => ({ signatureRequestId: r.id, documentHash: r.document.hash, documentId: r.document.id, filename: r.document.filename }))
      .sort((a, b) => (a.signatureRequestId < b.signatureRequestId ? -1 : 1));
    const manifestHash = sessionManifestHash(items);
    const otpChannels = [...new Set(requests.map((r) => r.otpChannel).filter((c) => c !== 'NONE'))] as OtpChannel[];
    const requirePasskey = requests.some((r) => r.requirePasskey);
    // A-11 — abrir la sesión es el punto de autenticación reciente. Con passkey o código obligatorios en el lote,
    // ese factor (verificado dentro de la sesión antes de cada firma) cumple; sin ninguno, se pide re-login ya.
    if (p.stepUp?.stale && !requirePasskey && otpChannels.length === 0) throw stepUpRequired(p.stepUp);

    const session = await this.prisma.signingSession.create({
      data: {
        tenantId: p.tenantId,
        signerId: p.signerId,
        items: items as unknown as object,
        manifestHash,
        requirePasskey,
        otpChannels,
        requireIdScan: requests.some((r) => r.requireIdScan),
        expiresAt: new Date(now + signingSessionTtlMs()),
      },
    });
    for (const item of items) {
      await this.collab.audit({
        signatureRequestId: item.signatureRequestId,
        actorId: p.signerId,
        action: 'SIGNING_SESSION_OPENED',
        payload: { signingSessionId: session.id, manifestHash, documents: items.length, expiresAt: session.expiresAt.toISOString() },
        tenantId: p.tenantId,
      });
    }
    return this.status(session.id, p.tenantId, p.signerId);
  }

  /** Sesión del firmante. `live` exige que siga vigente y abierta (para verificar o firmar). */
  private async load(id: string, tenantId: string, signerId: string, live = true): Promise<SigningSession> {
    const session = await this.prisma.signingSession.findFirst({ where: { id, tenantId, signerId } });
    if (!session) throw new NotFoundException('Sesión de firma no encontrada');
    if (live && session.closedAt) throw new GoneException({ error: 'SIGNING_SESSION_CLOSED', message: 'La sesión de firma se cerró; abre una nueva' });
    if (live && session.expiresAt.getTime() <= Date.now()) {
      throw new GoneException({ error: 'SIGNING_SESSION_EXPIRED', message: 'La sesión de firma venció; verifica de nuevo para seguir firmando' });
    }
    return session;
  }

  /** Lo que la UI necesita para armar la ceremonia de la sesión. */
  async status(id: string, tenantId: string, signerId: string) {
    const session = await this.load(id, tenantId, signerId, false);
    const items = itemsOf(session);
    const requests = await this.prisma.signatureRequest.findMany({
      where: { id: { in: items.map((i) => i.signatureRequestId) }, tenantId },
      select: { id: true, status: true, requireIdScan: true, requireIneValidation: true, requireLiveness: true, otpChannel: true, requirePasskey: true, signers: { select: { signerId: true, delegatedTo: true, status: true } } },
    });
    const byId = new Map(requests.map((r) => [r.id, r]));
    const captures = await this.prisma.signerIdCapture.findMany({
      where: { tenantId, signerId, signatureRequestId: { in: items.map((i) => i.signatureRequestId) } },
      select: { signatureRequestId: true },
    });
    const captured = new Set(captures.map((c) => c.signatureRequestId));
    // Validación de INE y prueba de vida: son por solicitud (el proveedor valida para ESE documento); la sesión solo
    // informa qué falta en cada documento.
    const withIdv = requests.filter((r) => r.requireIneValidation || r.requireLiveness).map((r) => r.id);
    const approvedIdv = withIdv.length
      ? await this.prisma.signerIdentityVerification.findMany({
          where: { tenantId, signerId, status: 'APPROVED', signatureRequestId: { in: withIdv } },
          select: { signatureRequestId: true, provider: true },
        })
      : [];
    const idvOk = new Set(approvedIdv.map((v) => `${v.signatureRequestId}|${v.provider}`));
    const otp = await Promise.all(
      session.otpChannels.map(async (channel) => ({
        channel,
        verified: Boolean(await this.otp.sessionVerification({ tenantId, signerId, signingSessionId: id, channel })),
      })),
    );
    const live = !session.closedAt && session.expiresAt.getTime() > Date.now();
    return {
      id: session.id,
      expiresAt: session.expiresAt,
      live,
      manifestHash: session.manifestHash,
      requirePasskey: session.requirePasskey,
      passkeyVerified: live && Boolean(session.passkeyVerifiedAt),
      otp: otp.map((o) => ({ ...o, verified: live && o.verified })),
      emailOtpAvailable: this.otp.emailAvailable,
      totpEnrolled: session.otpChannels.includes('TOTP') ? (await this.totp.status({ tenantId, actorId: signerId })).enrolled : null,
      requireIdScan: session.requireIdScan,
      idScanCaptured: items.every((i) => !byId.get(i.signatureRequestId)?.requireIdScan || captured.has(i.signatureRequestId)),
      items: items.map((i) => {
        const r = byId.get(i.signatureRequestId);
        const signer = r ? actingSigner(r.signers, signerId) : undefined;
        return {
          signatureRequestId: i.signatureRequestId,
          documentId: i.documentId,
          filename: i.filename,
          documentHash: i.documentHash,
          requestStatus: r?.status ?? null,
          myStatus: signer?.status ?? null,
          /** `null` = no se exige; `true`/`false` = aprobada o pendiente. */
          ineValidated: r?.requireIneValidation ? idvOk.has(`${i.signatureRequestId}|VERIFICAMEX`) : null,
          livenessPassed: r?.requireLiveness ? idvOk.has(`${i.signatureRequestId}|VERIFF`) : null,
        };
      }),
    };
  }

  async passkeyBegin(id: string, tenantId: string, signerId: string) {
    const session = await this.load(id, tenantId, signerId);
    const anchor = itemsOf(session)[0];
    if (!anchor) throw new ConflictException('La sesión no tiene documentos');
    return this.passkeys.beginForSession({
      signingSessionId: session.id,
      tenantId,
      signerId,
      manifestHash: session.manifestHash,
      anchorRequestId: anchor.signatureRequestId,
      expiresAt: session.expiresAt,
    });
  }

  async passkeyFinish(id: string, tenantId: string, signerId: string, body: { assertionId: string; response: AuthenticationResponseJSON }) {
    const session = await this.load(id, tenantId, signerId);
    const owned = await this.prisma.passkeyAssertion.count({ where: { id: body.assertionId, tenantId, signerId, signingSessionId: session.id } });
    if (owned !== 1) throw new NotFoundException('Verificación de passkey no encontrada');
    await this.passkeys.finish({ assertionId: body.assertionId, response: body.response, expectedSignerId: signerId, expectedTenantId: tenantId });
    await this.prisma.signingSession.updateMany({
      where: { id: session.id, tenantId, signerId },
      data: { passkeyAssertionId: body.assertionId, passkeyVerifiedAt: new Date() },
    });
    for (const item of itemsOf(session)) {
      await this.collab.audit({
        signatureRequestId: item.signatureRequestId,
        actorId: signerId,
        action: 'SIGNING_SESSION_PASSKEY_VERIFIED',
        payload: { signingSessionId: session.id, manifestHash: session.manifestHash, assertionId: body.assertionId },
        tenantId,
      });
    }
    return { ok: true as const };
  }

  async sendOtp(id: string, tenantId: string, signerId: string) {
    const session = await this.load(id, tenantId, signerId);
    if (!session.otpChannels.includes('EMAIL')) throw new BadRequestException('Ningún documento de esta sesión usa código por correo');
    const items = itemsOf(session);
    const request = await this.prisma.signatureRequest.findFirst({
      where: { id: { in: items.map((i) => i.signatureRequestId) }, tenantId, otpChannel: 'EMAIL' },
      include: { signers: true },
    });
    const signer = request ? actingSigner(request.signers, signerId) : undefined;
    if (!request || !signer) throw new NotFoundException('No eres firmante de los documentos de esta sesión');
    // Mismo criterio que la ceremonia de una solicitud: correo del firmante; el delegado usa su propio correo.
    const email = signer.delegatedTo ? (signerId.includes('@') ? signerId : null) : (signer.email ?? (signerId.includes('@') ? signerId : null));
    return this.otp.sendEmailCode({
      tenantId,
      signatureRequestId: request.id,
      signerId,
      signingSessionId: session.id,
      email,
      signerName: signer.delegatedTo ? signer.delegatedToName : signer.name,
      documentTitle: items.length === 1 ? items[0]!.filename : `${items.length} documentos`,
    });
  }

  async verifyOtp(id: string, tenantId: string, signerId: string, body: { code: string; challengeId?: string; channel?: OtpChannel }) {
    const session = await this.load(id, tenantId, signerId);
    const channel = body.channel ?? (session.otpChannels.length === 1 ? session.otpChannels[0] : body.challengeId ? 'EMAIL' : undefined);
    if (!channel || !session.otpChannels.includes(channel)) throw new BadRequestException('Esta sesión no exige ese código');
    const anchor = itemsOf(session)[0]!.signatureRequestId;
    const scope = { tenantId, signatureRequestId: anchor, signerId, signingSessionId: session.id, verifiedUntil: session.expiresAt };
    if (channel === 'EMAIL') {
      if (!body.challengeId) throw new BadRequestException('Falta el identificador del código enviado');
      return this.otp.verifyEmailCode({ ...scope, challengeId: body.challengeId, code: body.code });
    }
    return this.otp.verifyTotpCode({ ...scope, code: body.code });
  }

  /** INE una vez: se guarda cifrada en cada solicitud del lote que la exige (cada expediente lleva su copia). */
  async captureId(id: string, tenantId: string, signerId: string, files: { front?: Buffer; back?: Buffer }) {
    const session = await this.load(id, tenantId, signerId);
    const items = itemsOf(session);
    const needing = await this.prisma.signatureRequest.findMany({
      where: { id: { in: items.map((i) => i.signatureRequestId) }, tenantId, requireIdScan: true },
      select: { id: true },
    });
    if (needing.length === 0) throw new BadRequestException('Ningún documento de esta sesión pide la INE');
    let last: Awaited<ReturnType<IdCaptureService['capture']>> | null = null;
    for (const r of needing) {
      last = await this.idCapture.capture({ tenantId, signatureRequestId: r.id, signerId, ...files });
    }
    return { ...last!, documents: needing.length };
  }

  /** Portal público: la sesión debe incluir la solicitud del enlace (un enlace no opera sesiones de otras solicitudes). */
  async assertIncludes(id: string, tenantId: string, signerId: string, signatureRequestId: string): Promise<void> {
    const session = await this.load(id, tenantId, signerId, false);
    if (!itemsOf(session).some((i) => i.signatureRequestId === signatureRequestId)) throw new NotFoundException('Sesión de firma no encontrada');
  }

  async close(id: string, tenantId: string, signerId: string) {
    const session = await this.load(id, tenantId, signerId, false);
    if (session.closedAt) return { closed: true };
    await this.prisma.signingSession.updateMany({ where: { id, tenantId, signerId, closedAt: null }, data: { closedAt: new Date() } });
    await this.otp.closeSession({ tenantId, signingSessionId: id });
    return { closed: true };
  }

  /**
   * Candado de `sign()` (y del `begin` multilateral) con sesión: la sesión es del firmante y del tenant, sigue vigente,
   * incluye ESTA solicitud con ESTE hash de PDF, y tiene verificados la passkey y los códigos que la solicitud exige.
   * No gasta nada: la sesión sirve para todo el lote hasta que venza o se cierre.
   */
  async authorize(p: {
    signingSessionId: string;
    tenantId: string;
    signerId: string;
    signatureRequestId: string;
    documentHash: string;
    needPasskey: boolean;
    otpChannel: OtpChannel;
  }): Promise<SessionAuthorization> {
    const session = await this.load(p.signingSessionId, p.tenantId, p.signerId);
    const items = itemsOf(session);
    const item = items.find((i) => i.signatureRequestId === p.signatureRequestId);
    if (!item) {
      throw new ForbiddenException({ error: 'SIGNING_SESSION_SCOPE', message: 'Este documento no está en tu sesión de firma; ábrela de nuevo incluyéndolo' });
    }
    if (item.documentHash !== p.documentHash) {
      throw new ConflictException({ error: 'SIGNING_SESSION_HASH', message: 'El documento cambió desde que abriste la sesión de firma' });
    }

    const out: SessionAuthorization = { verifiedBy: [], proofs: [] };
    if (p.needPasskey) {
      if (!session.passkeyAssertionId || !session.passkeyVerifiedAt) {
        throw new ForbiddenException({ error: 'PASSKEY_REQUIRED', message: 'Verifica tu passkey en la sesión de firma antes de firmar' });
      }
      const proof = await this.passkeys.sessionProof({
        assertionId: session.passkeyAssertionId,
        tenantId: p.tenantId,
        signingSessionId: session.id,
        items,
        manifestHash: session.manifestHash,
      });
      if (!proof) throw new ConflictException({ error: 'PASSKEY_ASSERTION_INVALID', message: 'La verificación de passkey de la sesión no está completa' });
      out.verifiedBy.push('PASSKEY');
      out.passkeyCredentialId = String(proof.credentialId);
      out.proofs.push({ kind: 'PASSKEY_SESSION_BOUND', data: proof });
    }
    if (p.otpChannel !== 'NONE') {
      const v = await this.otp.sessionVerification({ tenantId: p.tenantId, signerId: p.signerId, signingSessionId: session.id, channel: p.otpChannel });
      if (!v) {
        throw new ForbiddenException({
          error: 'OTP_REQUIRED',
          message: p.otpChannel === 'TOTP' ? 'Verifica el código de tu app autenticadora en la sesión de firma' : 'Verifica el código de tu correo en la sesión de firma',
          channel: p.otpChannel,
        });
      }
      out.verifiedBy.push(`OTP:${p.otpChannel}`);
      out.proofs.push({
        kind: 'OTP',
        data: { channel: p.otpChannel, verifiedAt: v.verifiedAt.toISOString(), otpChallengeId: v.id, signingSessionId: session.id, manifestHash: session.manifestHash },
      });
    }
    return out;
  }
}
