import { ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PasskeyCeremonyService } from './passkey-ceremony.service';
import { PasskeyRegistrationService } from './passkey-registration.service';
import { WebauthnConfig } from './webauthn.config';
import { FLAG_UP, TestAuthenticator } from './test-authenticator';
import type { PrismaService } from '../prisma/prisma.service';
import type { CollaborationService } from '../collaboration/collaboration.service';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';

// Sin mocks de @simplewebauthn/server: la verificación criptográfica es real.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

function setup() {
  const config = new WebauthnConfig();
  const credentials: Row[] = [];
  const assertions: Row[] = [];
  const regChallenges: Row[] = [];
  let seq = 0;
  const sameBuf = (a: Buffer, b: Buffer) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

  const prisma = {
    signatureRequest: {
      findUnique: async () => ({ id: 'sr-1', tenantId: 't1', document: { hash: 'a'.repeat(64) } }),
    },
    passkeyCredential: {
      findMany: async ({ where }: Row) =>
        credentials.filter(
          (c) =>
            c.tenantId === where.tenantId &&
            (where.revokedAt === null ? !c.revokedAt : true) &&
            (where.OR
              ? where.OR.some(
                  (o: Row) => (o.userId && c.userId === o.userId) || (o.signerId && c.signerId === o.signerId),
                )
              : c.userId === where.userId),
        ),
      findUnique: async ({ where }: Row) =>
        credentials.find((c) => sameBuf(c.credentialId, where.credentialId)) ?? null,
      create: async ({ data }: Row) => {
        const row = { id: `cred-${++seq}`, signerId: null, createdAt: new Date(), ...data };
        credentials.push(row);
        return row;
      },
      // Síncrono entre comprobar y escribir: atómico como el UPDATE condicional de Postgres.
      updateMany: async ({ where, data }: Row) => {
        const row = credentials.find(
          (c) =>
            c.id === where.id &&
            c.tenantId === where.tenantId &&
            (where.userId === undefined || c.userId === where.userId) &&
            (where.revokedAt === null ? !c.revokedAt : true),
        );
        if (!row || (where.counter && !(row.counter < where.counter.lt))) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    passkeyAssertion: {
      create: async ({ data }: Row) => {
        const row = { id: `as-${++seq}`, verifiedAt: null, consumedAt: null, credentialId: null, ...data };
        assertions.push(row);
        return row;
      },
      findUnique: async ({ where }: Row) => assertions.find((a) => a.id === where.id) ?? null,
      findFirst: async ({ where }: Row) =>
        assertions.find(
          (a) =>
            a.id === where.id &&
            a.tenantId === where.tenantId &&
            (where.signingSessionId === undefined || a.signingSessionId === where.signingSessionId) &&
            (where.verifiedAt?.not === null ? a.verifiedAt !== null : true),
        ) ?? null,
      findUniqueOrThrow: async ({ where }: Row) => assertions.find((a) => a.id === where.id)!,
      updateMany: async ({ where, data }: Row) => {
        const row = assertions.find(
          (a) =>
            a.id === where.id &&
            (where.verifiedAt === null
              ? a.verifiedAt === null
              : where.verifiedAt?.not === null
                ? a.verifiedAt !== null
                : true) &&
            (where.consumedAt === null ? a.consumedAt === null : true) &&
            (!where.tenantId || a.tenantId === where.tenantId) &&
            (!where.signerId || a.signerId === where.signerId) &&
            (!where.signatureRequestId || a.signatureRequestId === where.signatureRequestId) &&
            (where.signingSessionId === null ? !a.signingSessionId : true),
        );
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    passkeyRegistrationChallenge: {
      create: async ({ data }: Row) => {
        const row = { id: `rc-${++seq}`, createdAt: new Date(), ...data };
        regChallenges.push(row);
        return row;
      },
      findFirst: async ({ where }: Row) =>
        [...regChallenges].reverse().find((c) => c.tenantId === where.tenantId && c.userId === where.userId) ??
        null,
      delete: async ({ where }: Row) => {
        regChallenges.splice(
          regChallenges.findIndex((c) => c.id === where.id),
          1,
        );
      },
    },
  } as unknown as PrismaService;

  const collab = { audit: vi.fn(async () => undefined) } as unknown as CollaborationService;
  const registration = new PasskeyRegistrationService(prisma, config);
  const ceremony = new PasskeyCeremonyService(prisma, collab, config);
  return { config, credentials, assertions, registration, ceremony };
}

const user = (actorId: string): AuthenticatedUser =>
  ({ actorId, tenantId: 't1', name: actorId }) as unknown as AuthenticatedUser;

async function enroll(s: ReturnType<typeof setup>, actorId: string, device = new TestAuthenticator()) {
  const u = user(actorId);
  const opts = await s.registration.beginRegistration(u);
  const res = device.register({ challenge: opts.challenge, origin: s.config.origin, rpID: s.config.rpID });
  await s.registration.finishRegistration(u, res as never);
  return device;
}

async function begin(s: ReturnType<typeof setup>, signerId: string) {
  const { assertionId, options } = await s.ceremony.begin({ tenantId: 't1', signatureRequestId: 'sr-1', signerId });
  return { assertionId, challenge: options.challenge };
}

describe('Passkey con autenticador software (verificación criptográfica real)', () => {
  let s: ReturnType<typeof setup>;
  let maria: TestAuthenticator;
  beforeEach(async () => {
    s = setup();
    maria = await enroll(s, 'maria');
  });

  const sign = (
    d: TestAuthenticator,
    challenge: string,
    over: Partial<Parameters<TestAuthenticator['assert']>[0]> = {},
  ) => d.assert({ challenge, origin: s.config.origin, rpID: s.config.rpID, signCount: 1, ...over }) as never;

  it('1. registro válido guarda credencial con counter y transports', () => {
    expect(s.credentials).toHaveLength(1);
    const c = s.credentials[0];
    expect(c.userId).toBe('maria');
    expect(c.counter).toBe(0n);
    expect(c.transports).toEqual(['internal']);
    expect(Buffer.from(c.credentialId).equals(maria.credentialId)).toBe(true);
  });

  it('2. begin->finish ok, el contador sube y la aserción se consume una sola vez', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(maria, challenge, { signCount: 7 }) }),
    ).resolves.toEqual({ ok: true });
    expect(s.credentials[0].counter).toBe(7n);
    const p = { assertionId, tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' };
    await expect(s.ceremony.consume(p)).resolves.toEqual({ credentialId: maria.id });
    await expect(s.ceremony.consume(p)).rejects.toMatchObject({ status: 409 });
  });

  it('3. replay de la misma aserción es rechazado', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    const res = sign(maria, challenge);
    await s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: res });
    await expect(s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: res })).rejects.toMatchObject({ status: 409 });
    // Una aserción NUEVA con el mismo signCount también cae (contador no avanza).
    const again = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId: again.assertionId, response: sign(maria, again.challenge, { signCount: 1 }) }),
    ).rejects.toThrow();
  });

  it('4. contador que no avanza (igual o menor) es rechazado', async () => {
    s.credentials[0].counter = 5n;
    for (const signCount of [5, 3]) {
      const { assertionId, challenge } = await begin(s, 'maria');
      await expect(
        s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(maria, challenge, { signCount }) }),
      ).rejects.toThrow();
    }
    expect(s.credentials[0].counter).toBe(5n);
  });

  it('5a. firma alterada (un byte) es rechazada', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    const res = sign(maria, challenge) as any;
    const sig = Buffer.from(res.response.signature, 'base64url');
    sig[sig.length - 1] ^= 0x01;
    res.response.signature = sig.toString('base64url');
    await expect(s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: res })).rejects.toThrow();
    expect(s.credentials[0].counter).toBe(0n);
  });

  it('5b. challenge de otra ceremonia es rechazado', async () => {
    const a = await begin(s, 'maria');
    const b = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId: a.assertionId, response: sign(maria, b.challenge) }),
    ).rejects.toThrow();
  });

  it('5c. origin distinto es rechazado', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(maria, challenge, { origin: 'https://evil.example' }) }),
    ).rejects.toThrow();
  });

  it('5d. rpId distinto es rechazado', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(maria, challenge, { rpID: 'evil.example' }) }),
    ).rejects.toThrow();
  });

  it('5e. type webauthn.create en lugar de webauthn.get es rechazado', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(maria, challenge, { type: 'webauthn.create' }) }),
    ).rejects.toThrow();
  });

  it('6. credencial de otro usuario del mismo tenant no satisface al firmante (403)', async () => {
    const carlos = await enroll(s, 'carlos');
    const { assertionId, challenge } = await begin(s, 'maria');
    const err = await s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(carlos, challenge) }).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(s.credentials.find((c) => c.userId === 'carlos')!.counter).toBe(0n);
  });

  it('7. aserción sin flag UV es rechazada (userVerification required)', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    await expect(
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: sign(maria, challenge, { flags: FLAG_UP }) }),
    ).rejects.toThrow();
    expect(s.credentials[0].counter).toBe(0n);
  });

  it('8. dos finish simultáneos con la misma aserción: exactamente uno gana', async () => {
    const { assertionId, challenge } = await begin(s, 'maria');
    const res = sign(maria, challenge);
    const results = await Promise.allSettled([
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: res }),
      s.ceremony.finish({ expectedTenantId: 't1', assertionId, response: res }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(s.credentials[0].counter).toBe(1n);
  });
});

describe('Passkey ligada al documento: prueba re-verificable sin el BFF', () => {
  it('la prueba guardada valida con la llave pública y deja de validar si cambia el documento', async () => {
    const { verifyPasskeyProof } = await import('../ceremony/passkey-proof');
    const s = setup();
    const device = await enroll(s, 'maria');
    const { assertionId, challenge } = await begin(s, 'maria');
    await s.ceremony.finish({
      expectedTenantId: 't1',
      assertionId,
      response: device.assert({ challenge, origin: s.config.origin, rpID: s.config.rpID, signCount: 1 }) as never,
    });
    const proof = await s.ceremony.documentBoundProof({ assertionId, tenantId: 't1' });
    expect(proof).toMatchObject({ documentHash: 'a'.repeat(64), signatureRequestId: 'sr-1', format: 'prestige-passkey-document-bound/v1' });
    await expect(verifyPasskeyProof(proof as never, 'a'.repeat(64))).resolves.toEqual({ ok: true });
    await expect(verifyPasskeyProof(proof as never, 'b'.repeat(64))).resolves.toMatchObject({ ok: false });
    await expect(verifyPasskeyProof({ ...(proof as object), documentHash: 'b'.repeat(64) } as never)).resolves.toMatchObject({ ok: false });
    const sig = Buffer.from((proof as { signature: string }).signature, 'base64url');
    sig[sig.length - 1] ^= 1;
    await expect(verifyPasskeyProof({ ...(proof as object), signature: sig.toString('base64url') } as never)).resolves.toMatchObject({ ok: false });
  });
});

describe('Passkeys en «Mi seguridad»: nombre, lista, último uso y revocación', () => {
  it('el alta guarda el nombre y la lista solo muestra las vigentes del usuario', async () => {
    const s = setup();
    const u = user('maria');
    const opts = await s.registration.beginRegistration(u);
    const device = new TestAuthenticator();
    const res = device.register({ challenge: opts.challenge, origin: s.config.origin, rpID: s.config.rpID });
    await s.registration.finishRegistration(u, res as never, '  Laptop de trabajo  ');
    await enroll(s, 'carlos');
    const mine = await s.registration.list(u);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ label: 'Laptop de trabajo', userId: 'maria' });
  });

  it('una firma verificada marca lastUsedAt; revocada ya no se ofrece ni firma, pero su prueba sigue verificable', async () => {
    const { verifyPasskeyProof } = await import('../ceremony/passkey-proof');
    const s = setup();
    const device = await enroll(s, 'maria');
    const sign = (challenge: string, signCount: number) =>
      device.assert({ challenge, origin: s.config.origin, rpID: s.config.rpID, signCount }) as never;

    const first = await begin(s, 'maria');
    await s.ceremony.finish({ expectedTenantId: 't1', assertionId: first.assertionId, response: sign(first.challenge, 1) });
    expect(s.credentials[0].lastUsedAt).toBeInstanceOf(Date);

    await expect(s.registration.revoke(user('maria'), s.credentials[0].id)).resolves.toEqual({ ok: true });
    expect(await s.registration.list(user('maria'))).toHaveLength(0);

    const again = await begin(s, 'maria');
    const offered = (await s.ceremony.begin({ tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' })).options.allowCredentials;
    expect(offered).toEqual([]);
    const err = await s.ceremony
      .finish({ expectedTenantId: 't1', assertionId: again.assertionId, response: sign(again.challenge, 2) })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(s.credentials[0].counter).toBe(1n);

    // La fila revocada conserva la llave pública: la firma anterior se sigue comprobando sin el BFF.
    const proof = await s.ceremony.documentBoundProof({ assertionId: first.assertionId, tenantId: 't1' });
    await expect(verifyPasskeyProof(proof as never, 'a'.repeat(64))).resolves.toEqual({ ok: true });
  });

  it('no se puede revocar la passkey de otro usuario ni de otro tenant (404) ni revocar dos veces', async () => {
    const s = setup();
    await enroll(s, 'maria');
    const id = s.credentials[0].id;
    await expect(s.registration.revoke(user('carlos'), id)).rejects.toMatchObject({ status: 404 });
    await expect(
      s.registration.revoke({ actorId: 'maria', tenantId: 'otro' } as unknown as AuthenticatedUser, id),
    ).rejects.toMatchObject({ status: 404 });
    expect(s.credentials[0].revokedAt).toBeUndefined();
    await s.registration.revoke(user('maria'), id);
    await expect(s.registration.revoke(user('maria'), id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('Sesión de firma: UNA aserción de passkey para un lote de documentos', () => {
  const items = [
    { signatureRequestId: 'sr-2', documentHash: 'b'.repeat(64) },
    { signatureRequestId: 'sr-1', documentHash: 'a'.repeat(64) },
  ];

  async function sessionAssertion(s: ReturnType<typeof setup>, device: TestAuthenticator) {
    const { sessionManifestHash } = await import('../ceremony/passkey-proof');
    const manifestHash = sessionManifestHash(items);
    const { assertionId, options } = await s.ceremony.beginForSession({
      signingSessionId: 'ss-1',
      tenantId: 't1',
      signerId: 'maria',
      manifestHash,
      anchorRequestId: 'sr-1',
      expiresAt: new Date(Date.now() + 30 * 60_000),
    });
    await s.ceremony.finish({
      expectedTenantId: 't1',
      expectedSignerId: 'maria',
      assertionId,
      response: device.assert({ challenge: options.challenge, origin: s.config.origin, rpID: s.config.rpID, signCount: 1 }) as never,
    });
    return { assertionId, manifestHash };
  }

  it('la prueba del lote valida para cada documento del lote y para ninguno fuera de él', async () => {
    const { verifyPasskeySessionProof, sessionBoundChallenge } = await import('../ceremony/passkey-proof');
    const s = setup();
    const device = await enroll(s, 'maria');
    const { assertionId, manifestHash } = await sessionAssertion(s, device);
    const proof = (await s.ceremony.sessionProof({ assertionId, tenantId: 't1', signingSessionId: 'ss-1', items, manifestHash })) as never as Record<string, unknown>;
    expect(proof).toMatchObject({ format: 'prestige-passkey-session-bound/v1', manifestHash, signingSessionId: 'ss-1' });
    expect(proof.challenge).toBe(sessionBoundChallenge({ manifestHash, nonce: String(proof.nonce) }));

    await expect(verifyPasskeySessionProof(proof as never, { documentHash: 'a'.repeat(64), signatureRequestId: 'sr-1' })).resolves.toEqual({ ok: true });
    await expect(verifyPasskeySessionProof(proof as never, { documentHash: 'b'.repeat(64), signatureRequestId: 'sr-2' })).resolves.toEqual({ ok: true });
    // Un documento que no estaba en el lote, o el hash de un documento con otra solicitud, no pasa.
    await expect(verifyPasskeySessionProof(proof as never, { documentHash: 'c'.repeat(64) })).resolves.toMatchObject({ ok: false });
    await expect(verifyPasskeySessionProof(proof as never, { documentHash: 'a'.repeat(64), signatureRequestId: 'sr-2' })).resolves.toMatchObject({ ok: false });
    // Meter un documento al lote después cambia el manifiesto: la prueba deja de validar.
    const tampered = { ...proof, items: [...items, { signatureRequestId: 'sr-9', documentHash: 'c'.repeat(64) }] };
    await expect(verifyPasskeySessionProof(tampered as never, { documentHash: 'c'.repeat(64) })).resolves.toMatchObject({ ok: false });
    const forged = { ...tampered, manifestHash: (await import('../ceremony/passkey-proof')).sessionManifestHash(tampered.items as never) };
    await expect(verifyPasskeySessionProof(forged as never, { documentHash: 'c'.repeat(64) })).resolves.toMatchObject({ ok: false });
  });

  it('la aserción de sesión no sirve como aserción de un solo documento', async () => {
    const s = setup();
    const device = await enroll(s, 'maria');
    const { assertionId } = await sessionAssertion(s, device);
    await expect(
      s.ceremony.consume({ assertionId, tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
