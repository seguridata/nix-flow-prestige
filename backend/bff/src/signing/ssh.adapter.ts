import { createHash } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { SignCommand, SignResult, SignerAdapter } from './signer-adapter';
import { SSHSIG_NAMESPACE, SshSigError, dearmor, sshSigningMessage, verifySshSignature } from '../ceremony/ssh/sshsig';
import { SshKeysService } from '../ceremony/ssh/ssh-keys.service';

/**
 * SSH — el firmante firma con su llave SSH (`ssh-keygen -Y sign -n prestige-firma@seguridata`) el mensaje que
 * amarra solicitud, firmante y hash del PDF congelado. No toca el PDF (como PASSKEY o ACCEPT): la firma SSHSIG, su
 * llave pública y el mensaje van al manifiesto, y cualquiera los re-verifica con `ssh-keygen -Y verify`.
 *
 * Un usuario interno (sesión) solo puede firmar con una llave que registró en «Mi seguridad». Un firmante externo
 * (enlace de un solo uso) firma con la llave que trae la firma; la huella queda en la evidencia.
 */
@Injectable()
export class SshSignerAdapter implements SignerAdapter {
  readonly method = 'SSH' as const;

  constructor(private readonly keys: SshKeysService) {}

  capabilities() {
    return { configured: true, reason: 'Firma SSHSIG de OpenSSH (ed25519, RSA ≥ 2048 con SHA-2, ECDSA P-256/384/521).' };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    if (!command.sshSignature?.trim()) {
      throw new BadRequestException('Falta la firma SSH: pega el contenido del archivo .sig que generó ssh-keygen');
    }
    const message = sshSigningMessage({
      signatureRequestId: command.signatureRequestId,
      signerId: command.signerId,
      documentHash: command.documentHash,
    });
    let check;
    try {
      check = verifySshSignature(command.sshSignature, Buffer.from(message, 'utf8'));
    } catch (error) {
      throw new BadRequestException(error instanceof SshSigError ? error.message : 'Firma SSH inválida');
    }
    const registered = await this.keys.isRegistered(command.tenantId, command.signerId, check.publicKey.fingerprint);
    if (command.channel !== 'link' && !registered) {
      throw new ForbiddenException({
        error: 'SSH_KEY_NOT_REGISTERED',
        message: `La llave ${check.publicKey.fingerprint} no está registrada a tu nombre. Agrégala en «Mi seguridad».`,
      });
    }
    const signatureHash = createHash('sha256').update(dearmor(command.sshSignature)).digest('hex');
    return {
      algorithm: `SSHSIG (${check.publicKey.algorithm}, ${check.hashAlgorithm})`,
      provider: `ssh:${check.publicKey.fingerprint}`,
      signatureHash,
      proofs: [
        {
          kind: 'SSH_SIGNATURE',
          data: {
            format: 'sshsig/v1',
            namespace: SSHSIG_NAMESPACE,
            message,
            signature: command.sshSignature.trim(),
            publicKey: check.publicKey.line,
            fingerprint: check.publicKey.fingerprint,
            algorithm: check.publicKey.algorithm,
            hashAlgorithm: check.hashAlgorithm,
            keyRegistered: registered,
            verifyWith: `ssh-keygen -Y verify -f allowed_signers -I <firmante> -n ${SSHSIG_NAMESPACE} -s firma.sig < mensaje.txt`,
          },
        },
      ],
    };
  }
}
