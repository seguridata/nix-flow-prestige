import { randomBytes, createHash } from 'node:crypto';
import { ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticatorTransport,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import { PrismaService } from '../prisma/prisma.service';
import { CollaborationService } from '../collaboration/collaboration.service';
import { WebauthnConfig } from './webauthn.config';
import { sessionBoundChallenge, type SessionItem } from '../ceremony/passkey-proof';

const ASSERTION_TTL_MS = 5 * 60_000;

/**
 * Ceremonia de verificación de presencia (WebAuthn) atada a una firma
 * concreta. El challenge = sha256(frozenHash || signatureRequestId || nonce)
 * (patrón de AGENTS.md): una aserción sirve para ESTA solicitud y ESTE hash,
 * no para "cualquier firma" del mismo firmante.
 */
@Injectable()
export class PasskeyCeremonyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collab: CollaborationService,
    private readonly config: WebauthnConfig,
  ) {}

  async begin(params: { signatureRequestId: string; signerId: string; tenantId: string }) {
    const request = await this.prisma.signatureRequest.findUnique({
      where: { id: params.signatureRequestId, tenantId: params.tenantId },
      include: { document: true },
    });
    if (!request) throw new NotFoundException('Solicitud de firma no encontrada');

    const nonce = randomBytes(16).toString('hex');
    const challengeBytes = createHash('sha256')
      .update(`${request.document.hash}|${request.id}|${nonce}`)
      .digest();

    const credentials = await this.prisma.passkeyCredential.findMany({
      where: {
        tenantId: request.tenantId,
        // El registro interno guarda `userId` (= actorId); `signerId` queda
        // para credenciales atadas a un firmante externo. Se aceptan ambos.
        OR: [{ userId: params.signerId }, { signerId: params.signerId }],
        // Una passkey revocada en «Mi seguridad» ya no se ofrece al navegador.
        revokedAt: null,
      },
      select: { credentialId: true, transports: true },
    });
    // Un firmante externo sin passkey registrada llega aquí con la lista
    // vacía: el navegador simplemente no encontrará credencial que ofrecer, y
    // `finish` nunca se llega a invocar. No es un caso de error de `begin`.

    const options = await generateAuthenticationOptions({
      rpID: this.config.rpID,
      userVerification: 'required',
      challenge: challengeBytes,
      allowCredentials: credentials.map((c) => ({
        id: Buffer.from(c.credentialId).toString('base64url'),
        transports: c.transports as AuthenticatorTransport[],
      })),
    });

    const assertion = await this.prisma.passkeyAssertion.create({
      data: {
        tenantId: request.tenantId,
        signatureRequestId: request.id,
        signerId: params.signerId,
        nonce,
        challengeHash: options.challenge,
        // Passkey ligada al documento: el hash con el que se armó el challenge queda junto a la aserción.
        documentHash: request.document.hash,
        expiresAt: new Date(Date.now() + ASSERTION_TTL_MS),
      },
    });

    return { assertionId: assertion.id, options };
  }

  /**
   * Sesión de firma: UNA aserción para el lote. challenge = sha256(`prestige-signing-session/v1|manifestHash|nonce`).
   * La fila se ancla a la primera solicitud del lote (columna obligatoria) y a la sesión; `consume`/`assertUsable` de
   * un solo documento la rechazan (`signingSessionId: null`), solo la sesión puede usarla.
   */
  async beginForSession(params: { signingSessionId: string; tenantId: string; signerId: string; manifestHash: string; anchorRequestId: string; expiresAt: Date }) {
    const nonce = randomBytes(16).toString('hex');
    const challengeBytes = Buffer.from(sessionBoundChallenge({ manifestHash: params.manifestHash, nonce }), 'base64url');
    const credentials = await this.prisma.passkeyCredential.findMany({
      where: { tenantId: params.tenantId, OR: [{ userId: params.signerId }, { signerId: params.signerId }], revokedAt: null },
      select: { credentialId: true, transports: true },
    });
    const options = await generateAuthenticationOptions({
      rpID: this.config.rpID,
      userVerification: 'required',
      challenge: challengeBytes,
      allowCredentials: credentials.map((c) => ({
        id: Buffer.from(c.credentialId).toString('base64url'),
        transports: c.transports as AuthenticatorTransport[],
      })),
    });
    const assertion = await this.prisma.passkeyAssertion.create({
      data: {
        tenantId: params.tenantId,
        signatureRequestId: params.anchorRequestId,
        signerId: params.signerId,
        nonce,
        challengeHash: options.challenge,
        signingSessionId: params.signingSessionId,
        // El reto vence como uno normal (5 min) aunque la sesión dure más.
        expiresAt: new Date(Math.min(Date.now() + ASSERTION_TTL_MS, params.expiresAt.getTime())),
      },
    });
    return { assertionId: assertion.id, options };
  }

  /**
   * Prueba de passkey de una sesión de firma (`prestige-passkey-session-bound/v1`): el lote completo, el nonce, el
   * challenge y la aserción cruda. Con la llave pública de la credencial cualquiera la re-verifica sin el BFF.
   */
  async sessionProof(params: { assertionId: string; tenantId: string; signingSessionId: string; items: SessionItem[]; manifestHash: string }): Promise<Record<string, unknown> | null> {
    const a = await this.prisma.passkeyAssertion.findFirst({
      where: { id: params.assertionId, tenantId: params.tenantId, signingSessionId: params.signingSessionId, verifiedAt: { not: null } },
    });
    if (!a?.credentialId || !a.authenticatorData || !a.clientDataJSON || !a.signature) return null;
    const credential = await this.prisma.passkeyCredential.findUnique({ where: { credentialId: a.credentialId, tenantId: a.tenantId } });
    if (!credential) return null;
    const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
    return {
      format: 'prestige-passkey-session-bound/v1',
      challengeRule:
        'manifestHash = hex(sha256(utf8(lineas "signatureRequestId:documentHash" ordenadas por signatureRequestId, unidas con "\\n"))); ' +
        'challenge = base64url(sha256(utf8("prestige-signing-session/v1|" + manifestHash + "|" + nonce)))',
      signingSessionId: params.signingSessionId,
      items: params.items.map((i) => ({ signatureRequestId: i.signatureRequestId, documentHash: i.documentHash })),
      manifestHash: params.manifestHash,
      nonce: a.nonce,
      challenge: a.challengeHash,
      rpId: this.config.rpID,
      origin: this.config.origin,
      credentialId: b64u(a.credentialId),
      credentialPublicKeyCose: b64u(credential.publicKey),
      authenticatorData: b64u(a.authenticatorData),
      clientDataJSON: b64u(a.clientDataJSON),
      signature: b64u(a.signature),
      verifiedAt: a.verifiedAt?.toISOString(),
    };
  }

  /**
   * Variante autenticada (firmante interno): el firmante ES `user.actorId`
   * (o el delegado de un firmante). Solo emite el challenge si la solicitud es
   * del tenant del usuario y el usuario figura como firmante/delegado.
   */
  async beginForUser(user: { actorId: string; tenantId: string }, signatureRequestId: string) {
    const request = await this.prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, tenantId: user.tenantId },
      include: { signers: true },
    });
    if (!request) throw new NotFoundException('Solicitud de firma no encontrada');
    const isSigner = request.signers.some(
      (s) => s.signerId === user.actorId || s.delegatedTo === user.actorId,
    );
    if (!isSigner) throw new ForbiddenException('No eres firmante de esta solicitud');
    return this.begin({ signatureRequestId, signerId: user.actorId, tenantId: user.tenantId });
  }

  async finish(params: {
    assertionId: string;
    response: AuthenticationResponseJSON;
    /** Si se pasa, la aserción debe ser de este firmante (lo usa el endpoint autenticado). */
    expectedSignerId?: string;
    expectedTenantId: string;
  }) {
    const assertion = await this.prisma.passkeyAssertion.findUnique({
      where: { id: params.assertionId, tenantId: params.expectedTenantId },
    });
    if (!assertion) throw new NotFoundException('Verificación de passkey no encontrada');
    if (
      (params.expectedSignerId && assertion.signerId !== params.expectedSignerId) ||
      (params.expectedTenantId && assertion.tenantId !== params.expectedTenantId)
    ) {
      throw new NotFoundException('Verificación de passkey no encontrada');
    }
    if (assertion.verifiedAt || assertion.consumedAt) {
      throw new ConflictException('Esta verificación de passkey ya se resolvió');
    }
    if (assertion.expiresAt.getTime() < Date.now()) {
      throw new GoneException('La verificación de passkey expiró; pide un challenge nuevo');
    }

    const credentialId = Buffer.from(params.response.id, 'base64url');
    const credential = await this.prisma.passkeyCredential.findUnique({ where: { credentialId, tenantId: assertion.tenantId } });
    if (!credential || credential.tenantId !== assertion.tenantId) {
      throw new NotFoundException('Passkey no registrada para este firmante');
    }
    // La credencial debe pertenecer al firmante de ESTA aserción: otra
    // passkey del mismo tenant no puede satisfacer la firma de alguien más.
    if (credential.userId !== assertion.signerId && credential.signerId !== assertion.signerId) {
      throw new ForbiddenException('La passkey no pertenece a este firmante');
    }
    if (credential.revokedAt) {
      throw new ForbiddenException('Esta passkey fue revocada; usa otra o registra una nueva en Mi seguridad');
    }

    const verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge: assertion.challengeHash,
      expectedOrigin: this.config.origin,
      expectedRPID: this.config.rpID,
      credential: {
        id: params.response.id,
        publicKey: new Uint8Array(credential.publicKey),
        counter: Number(credential.counter),
        transports: credential.transports as AuthenticatorTransport[],
      },
    });
    if (!verification.verified) {
      throw new ConflictException('La verificación de la passkey falló');
    }

    const newCounter = verification.authenticationInfo.newCounter;
    const storedCounter = Number(credential.counter);
    // Un contador que no avanza es la señal clásica de clon o reintento. Solo
    // se tolera 0 cuando el guardado también es 0 (autenticadores sin contador).
    if (newCounter <= storedCounter && !(newCounter === 0 && storedCounter === 0)) {
      throw new ConflictException({
        error: 'PASSKEY_REPLAY',
        message: 'El contador de la passkey no avanzó: posible reintento o clon',
      });
    }

    // Avance ATÓMICO del contador: dos finish concurrentes con la misma
    // aserción del autenticador no pueden pasar ambos (solo uno ve count 1).
    if (newCounter > 0) {
      const advanced = await this.prisma.passkeyCredential.updateMany({
        where: { id: credential.id, tenantId: assertion.tenantId, counter: { lt: BigInt(newCounter) } },
        data: { counter: BigInt(newCounter) },
      });
      if (advanced.count !== 1) {
        throw new ConflictException({
          error: 'PASSKEY_REPLAY',
          message: 'El contador de la passkey no avanzó: posible reintento o clon',
        });
      }
    }
    // Reclamo único de la aserción: si otra petición la resolvió mientras
    // tanto, esta pierde.
    const claimed = await this.prisma.passkeyAssertion.updateMany({
      where: { id: assertion.id, tenantId: assertion.tenantId, verifiedAt: null, consumedAt: null },
      data: {
        verifiedAt: new Date(),
        credentialId,
        // Aserción cruda: con la llave pública de la credencial cualquiera re-verifica sin el BFF.
        authenticatorData: Buffer.from(params.response.response.authenticatorData, 'base64url'),
        clientDataJSON: Buffer.from(params.response.response.clientDataJSON, 'base64url'),
        signature: Buffer.from(params.response.response.signature, 'base64url'),
      },
    });
    if (claimed.count !== 1) {
      throw new ConflictException('Esta verificación de passkey ya se resolvió');
    }
    await this.prisma.passkeyCredential.updateMany({
      where: { id: credential.id, tenantId: assertion.tenantId },
      data: { lastUsedAt: new Date() },
    });

    await this.collab.audit({
      signatureRequestId: assertion.signatureRequestId,
      actorId: assertion.signerId,
      action: 'PASSKEY_ASSERTED',
      payload: { credentialId: params.response.id, counter: newCounter },
    });

    return { ok: true as const };
  }

  /**
   * Gasta una aserción ya verificada. `signerId` debe ser el firmante ACTUANTE
   * (el mismo con el que se hizo `begin`: actorId del usuario / signerId del
   * enlace), no el firmante original cuando hay delegación.
   * Un solo `updateMany` con todas las
   * condiciones en el `where` es la comprobación Y el gasto: dos peticiones
   * concurrentes con el mismo `assertionId` no pueden ver ambas `count === 1`.
   */
  /**
   * Comprueba, SIN gastarla, que la aserción sigue siendo utilizable (verificada, vigente y de este firmante, solicitud
   * y tenant). Lo usa `begin` de la firma multilateral para no tocar el servicio remoto sin passkey; el gasto real
   * ocurre en `consume` al firmar.
   */
  async assertUsable(params: { assertionId: string; tenantId: string; signatureRequestId: string; signerId: string }): Promise<void> {
    const count = await this.prisma.passkeyAssertion.count({
      where: {
        id: params.assertionId,
        tenantId: params.tenantId,
        signatureRequestId: params.signatureRequestId,
        signerId: params.signerId,
        verifiedAt: { not: null },
        consumedAt: null,
        expiresAt: { gt: new Date() },
        // Una aserción de sesión de firma no vale como aserción de un solo documento (su challenge es del lote).
        signingSessionId: null,
      },
    });
    if (count !== 1) {
      throw new ConflictException({
        error: 'PASSKEY_ASSERTION_INVALID',
        message: 'La verificación de passkey no existe, ya se usó, o no corresponde a esta firma',
      });
    }
  }

  async consume(params: {
    assertionId: string;
    tenantId: string;
    signatureRequestId: string;
    signerId: string;
  }): Promise<{ credentialId: string }> {
    const updated = await this.prisma.passkeyAssertion.updateMany({
      where: {
        id: params.assertionId,
        tenantId: params.tenantId,
        signatureRequestId: params.signatureRequestId,
        signerId: params.signerId,
        verifiedAt: { not: null },
        consumedAt: null,
        expiresAt: { gt: new Date() },
        signingSessionId: null,
      },
      data: { consumedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new ConflictException({
        error: 'PASSKEY_ASSERTION_INVALID',
        message: 'La verificación de passkey no existe, ya se usó, o no corresponde a esta firma',
      });
    }
    const row = await this.prisma.passkeyAssertion.findUniqueOrThrow({
      where: { id: params.assertionId, tenantId: params.tenantId },
    });
    return { credentialId: Buffer.from(row.credentialId!).toString('base64url') };
  }

  /**
   * Prueba «passkey ligada al documento» de una aserción ya verificada: todo lo necesario para comprobar, fuera
   * del BFF, que esta credencial firmó el challenge sha256(documentHash|signatureRequestId|nonce). `null` si la
   * aserción es anterior a este formato (no guardó los datos crudos).
   */
  async documentBoundProof(params: { assertionId: string; tenantId: string }): Promise<Record<string, unknown> | null> {
    const a = await this.prisma.passkeyAssertion.findUnique({ where: { id: params.assertionId, tenantId: params.tenantId } });
    if (!a?.credentialId || !a.authenticatorData || !a.clientDataJSON || !a.signature || !a.documentHash) return null;
    const credential = await this.prisma.passkeyCredential.findUnique({ where: { credentialId: a.credentialId, tenantId: a.tenantId } });
    if (!credential) return null;
    const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
    return {
      format: 'prestige-passkey-document-bound/v1',
      challengeRule: 'base64url(sha256(utf8(documentHash + "|" + signatureRequestId + "|" + nonce)))',
      documentHash: a.documentHash,
      signatureRequestId: a.signatureRequestId,
      nonce: a.nonce,
      challenge: a.challengeHash,
      rpId: this.config.rpID,
      origin: this.config.origin,
      credentialId: b64u(a.credentialId),
      credentialPublicKeyCose: b64u(credential.publicKey),
      authenticatorData: b64u(a.authenticatorData),
      clientDataJSON: b64u(a.clientDataJSON),
      signature: b64u(a.signature),
      verifiedAt: a.verifiedAt?.toISOString(),
    };
  }
}
