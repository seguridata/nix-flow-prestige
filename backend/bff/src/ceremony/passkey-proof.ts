import { createHash } from 'node:crypto';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';

export interface PasskeyDocumentProof {
  documentHash: string;
  signatureRequestId: string;
  nonce: string;
  challenge: string;
  rpId: string;
  origin: string;
  credentialId: string;
  credentialPublicKeyCose: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/** challenge = base64url(sha256(documentHash|signatureRequestId|nonce)), la misma regla de `PasskeyCeremonyService.begin`. */
export function documentBoundChallenge(p: { documentHash: string; signatureRequestId: string; nonce: string }): string {
  return createHash('sha256').update(`${p.documentHash}|${p.signatureRequestId}|${p.nonce}`).digest('base64url');
}

/**
 * Re-verifica la prueba de una passkey ligada al documento: (1) el challenge sale del hash del PDF, la solicitud y
 * el nonce; (2) la firma WebAuthn de la credencial cubre ese challenge, el origen y el RP. Lo usa el verificador
 * del manifiesto; el verificador offline (`verifier/verify.mjs`) hace lo mismo sin dependencias.
 */
export async function verifyPasskeyProof(proof: PasskeyDocumentProof, expectedDocumentHash?: string): Promise<{ ok: boolean; reason?: string }> {
  if (expectedDocumentHash && proof.documentHash !== expectedDocumentHash) {
    return { ok: false, reason: 'El hash del documento de la prueba no es el del PDF congelado' };
  }
  const challenge = documentBoundChallenge(proof);
  if (challenge !== proof.challenge) return { ok: false, reason: 'El challenge no corresponde a documento|solicitud|nonce' };
  return verifyWebauthnOver(proof);
}

/** Verifica la firma WebAuthn cruda de una prueba contra su challenge, origen y RP (sin contador: es re-verificación). */
async function verifyWebauthnOver(proof: {
  challenge: string;
  rpId: string;
  origin: string;
  credentialId: string;
  credentialPublicKeyCose: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}): Promise<{ ok: boolean; reason?: string }> {
  try {
    const result = await verifyAuthenticationResponse({
      response: {
        id: proof.credentialId,
        rawId: proof.credentialId,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          authenticatorData: proof.authenticatorData,
          clientDataJSON: proof.clientDataJSON,
          signature: proof.signature,
        },
      },
      expectedChallenge: proof.challenge,
      expectedOrigin: proof.origin,
      expectedRPID: proof.rpId,
      requireUserVerification: true,
      credential: {
        id: proof.credentialId,
        publicKey: new Uint8Array(Buffer.from(proof.credentialPublicKeyCose, 'base64url')),
        counter: 0,
      },
    });
    return result.verified ? { ok: true } : { ok: false, reason: 'La firma WebAuthn no valida' };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

/* ------------------------------------------------------------------------------------------------------------------
 * Sesión de firma: UNA aserción de passkey cubre un lote fijo de documentos. El challenge deriva del manifiesto del
 * lote (solicitud + hash del PDF congelado de cada documento), así que la prueba sigue ligada a cada documento: cada
 * expediente guarda la lista completa y cualquiera comprueba que su documento está en ella y que la passkey la firmó.
 * ---------------------------------------------------------------------------------------------------------------- */

export interface SessionItem {
  signatureRequestId: string;
  documentHash: string;
}

export const SESSION_CHALLENGE_PREFIX = 'prestige-signing-session/v1';

/** Líneas `signatureRequestId:documentHash` ordenadas por solicitud, unidas con `\n`. */
export function sessionManifestText(items: readonly SessionItem[]): string {
  return [...items]
    .sort((a, b) => (a.signatureRequestId < b.signatureRequestId ? -1 : a.signatureRequestId > b.signatureRequestId ? 1 : 0))
    .map((i) => `${i.signatureRequestId}:${i.documentHash}`)
    .join('\n');
}

/** sha256 hex del manifiesto del lote. */
export function sessionManifestHash(items: readonly SessionItem[]): string {
  return createHash('sha256').update(sessionManifestText(items)).digest('hex');
}

/** challenge = base64url(sha256(`prestige-signing-session/v1|manifestHash|nonce`)). */
export function sessionBoundChallenge(p: { manifestHash: string; nonce: string }): string {
  return createHash('sha256').update(`${SESSION_CHALLENGE_PREFIX}|${p.manifestHash}|${p.nonce}`).digest('base64url');
}

export interface PasskeySessionProof {
  items: SessionItem[];
  manifestHash: string;
  nonce: string;
  challenge: string;
  rpId: string;
  origin: string;
  credentialId: string;
  credentialPublicKeyCose: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/**
 * Re-verifica la prueba de passkey de una sesión de firma: (1) ESTE documento (solicitud + hash) está en el lote;
 * (2) el hash del manifiesto sale de la lista; (3) el challenge sale del manifiesto y el nonce; (4) la firma WebAuthn
 * de la credencial cubre ese challenge, el origen y el RP.
 */
export async function verifyPasskeySessionProof(
  proof: PasskeySessionProof,
  expected?: { documentHash: string; signatureRequestId?: string },
): Promise<{ ok: boolean; reason?: string }> {
  if (!Array.isArray(proof.items) || proof.items.length === 0) return { ok: false, reason: 'La prueba no trae el lote de documentos' };
  if (expected) {
    const inBatch = proof.items.some(
      (i) => i.documentHash === expected.documentHash && (!expected.signatureRequestId || i.signatureRequestId === expected.signatureRequestId),
    );
    if (!inBatch) return { ok: false, reason: 'Este documento no está en el lote que cubrió la passkey' };
  }
  if (sessionManifestHash(proof.items) !== proof.manifestHash) return { ok: false, reason: 'El hash del manifiesto no corresponde a la lista del lote' };
  if (sessionBoundChallenge(proof) !== proof.challenge) return { ok: false, reason: 'El challenge no corresponde a manifiesto|nonce' };
  return verifyWebauthnOver(proof);
}
