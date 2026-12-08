import { createHash } from 'node:crypto';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { WebauthnConfig } from './webauthn.config';

const CHALLENGE_TTL_MS = 5 * 60_000;

/** Lo que «Mi seguridad» muestra de una passkey: nunca la llave pública ni el contador. */
const LISTED = { id: true, label: true, transports: true, createdAt: true, lastUsedAt: true } as const;

/**
 * Alta, lista y revocación de passkeys para usuarios internos (Keycloak), siempre dentro del tenant activo del
 * usuario. El registro externo de un firmante invitado no existe: su factor de presencia es el enlace de un solo
 * uso, no una cuenta.
 */
@Injectable()
export class PasskeyRegistrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: WebauthnConfig,
  ) {}

  /** Passkeys vigentes del usuario en su tenant activo (las revocadas no se listan). */
  list(user: AuthenticatedUser) {
    return this.prisma.passkeyCredential.findMany({
      where: { tenantId: user.tenantId, userId: user.actorId, revokedAt: null },
      orderBy: { createdAt: 'asc' },
      select: LISTED,
    });
  }

  async beginRegistration(user: AuthenticatedUser) {
    const existing = await this.prisma.passkeyCredential.findMany({
      where: { tenantId: user.tenantId, userId: user.actorId, revokedAt: null },
      select: { credentialId: true, transports: true },
    });

    const options = await generateRegistrationOptions({
      rpName: this.config.rpName,
      rpID: this.config.rpID,
      // user.id estable por (tenant, actor): el autenticador agrupa las passkeys de la misma cuenta en vez de
      // mostrar una «persona» distinta por cada alta. Es un hash, no expone el actorId.
      userID: new Uint8Array(createHash('sha256').update(`${user.tenantId}|${user.actorId}`).digest()),
      userName: user.email ?? user.actorId,
      userDisplayName: user.name ?? user.email ?? user.actorId,
      attestationType: 'none',
      // Excluye los autenticadores que ya tienen una passkey vigente de esta cuenta: el navegador avisa en vez de
      // crear un duplicado.
      excludeCredentials: existing.map((c) => ({
        id: Buffer.from(c.credentialId).toString('base64url'),
        transports: c.transports as AuthenticatorTransport[],
      })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });

    // Se persiste el challenge que la librería ya codificó (`options.challenge`),
    // nunca uno recalculado — mismo motivo que en PasskeyCeremonyService.
    await this.prisma.passkeyRegistrationChallenge.create({
      data: {
        tenantId: user.tenantId,
        userId: user.actorId,
        challenge: options.challenge,
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      },
    });

    return options;
  }

  async finishRegistration(user: AuthenticatedUser, response: RegistrationResponseJSON, label?: string) {
    const pending = await this.prisma.passkeyRegistrationChallenge.findFirst({
      where: { tenantId: user.tenantId, userId: user.actorId, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!pending) {
      throw new NotFoundException('No hay un registro de passkey en curso; pide un challenge nuevo');
    }

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: this.config.origin,
      expectedRPID: this.config.rpID,
    });
    // El challenge es de un solo uso incluso si la verificación falla: un
    // reintento pide uno nuevo, no reutiliza el mismo.
    await this.prisma.passkeyRegistrationChallenge.delete({ where: { id: pending.id, tenantId: user.tenantId } });

    if (!verification.verified || !verification.registrationInfo) {
      throw new ForbiddenException('El registro de la passkey falló');
    }

    const { credential } = verification.registrationInfo;
    return this.prisma.passkeyCredential.create({
      data: {
        tenantId: user.tenantId,
        userId: user.actorId,
        credentialId: Buffer.from(credential.id, 'base64url'),
        publicKey: Buffer.from(credential.publicKey),
        counter: BigInt(credential.counter),
        transports: credential.transports ?? [],
        label: label?.trim() || null,
      },
      select: LISTED,
    });
  }

  /**
   * Revoca una passkey propia. No borra la fila: su llave pública hace falta para re-verificar las pruebas de
   * firmas pasadas. Una passkey de otro usuario o de otro tenant responde 404, igual que una inexistente.
   */
  async revoke(user: AuthenticatedUser, id: string) {
    const updated = await this.prisma.passkeyCredential.updateMany({
      where: { id, tenantId: user.tenantId, userId: user.actorId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count !== 1) throw new NotFoundException('Passkey no encontrada');
    return { ok: true as const };
  }
}
