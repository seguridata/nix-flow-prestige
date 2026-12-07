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
