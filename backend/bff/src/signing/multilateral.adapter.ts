import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger } from '@nestjs/common';
import { MultilateralClient } from './multilateral/multilateral.client';
import { buildDetachedPkcs7 } from './multilateral/pkcs7-detached';
import { parseSigningMaterial } from './multilateral/signing-material';
import type { ReconcileResult, SignCommand, SignResult, SignerAdapter, SignedCertificate } from './signer-adapter';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * MULTILATERAL — firma digital con certificado propio del firmante contra el
 * servicio multilateral de SeguriData. El firmante entrega certificado, llave y
 * contraseña (PEM); la llave se abre en memoria, firma el hash que dicta el
 * servicio y se descarta: al servicio solo llega el PKCS#7 y el certificado
 * público (nunca se usa `signWithHash`, que recibiría la llave).
 */
@Injectable()
export class MultilateralSignerAdapter implements SignerAdapter {
  readonly method = 'MULTILATERAL' as const;
  private readonly log = new Logger(MultilateralSignerAdapter.name);

  constructor(private readonly client: MultilateralClient) {}

  capabilities() {
    return this.client.isConfigured()
      ? { configured: true, reason: 'Firma con certificado propio del firmante contra el servicio multilateral de SeguriData.' }
      : { configured: false, reason: 'Falta configurar MULTILATERAL_BASE_URL, MULTILATERAL_USER y MULTILATERAL_PASSWORD.' };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    if (!command.multilateral) {
      throw new BadRequestException({
        error: 'MULTILATERAL_MATERIAL_REQUIRED',
        message: 'La firma multilateral exige certificado, llave privada y contraseña',
      });
    }

    // Se valida el material antes de tocar el servicio: un material inválido no crea procesos.
    const material = parseSigningMaterial({
      certificatePem: command.multilateral.certificatePem,
      privateKeyPem: command.multilateral.privateKeyPem,
      password: command.multilateral.password,
    });

    let processId = command.multilateralProcessId;
    if (processId) {
      const { state } = await this.client.status(processId);
      if (state !== 'PENDING') {
        throw new ConflictException({
          error: 'MULTILATERAL_PROCESS_CLOSED',
          message: 'El proceso de firma multilateral de esta solicitud ya terminó y no admite más firmas',
        });
      }
    } else {
      processId = (await this.client.createProcess(`${command.documentId}.pdf`, command.pdfBytes)).processId;
    }

    const hash = await this.client.getHash(processId, material.certificateDer);
    const pkcs7 = buildDetachedPkcs7(material, hash, new Date());
    await this.client.registerSignature(processId, {
      // La colección muestra el serial como número decimal; X509 lo entrega en hexadecimal.
      serial: BigInt(`0x${material.serialNumber}`).toString(10),
      pkcs7,
      name: 'Firma.pdf',
    });

    const certificate: SignedCertificate = {
      serialNumber: material.serialNumber,
      subject: material.subject,
      issuer: material.issuer,
      notBefore: material.notBefore,
      notAfter: material.notAfter,
    };
    const base = {
      algorithm: 'SHA256withRSA · PKCS#7 desprendido (firma multilateral)',
      provider: 'seguridata-multilateral',
      signatureHash: sha256(pkcs7),
      certificate,
      multilateralProcessId: processId,
    };

    this.log.log(`Firma multilateral registrada por ${command.signerId} (proceso ${processId})`);
    if (!command.isLastSigner) return base;

    try {
      const { signedPdf } = await this.client.finalize(processId);
      return signedPdf ? { ...base, signedPdf } : base;
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      // La firma ya quedó registrada: se deja pendiente para que el reconciliador finalice.
      this.log.warn(`No se pudo finalizar el proceso ${processId}; queda pendiente de reconciliar`);
      return {
        ...base,
        pending: true,
        pendingRef: processId,
        detail: 'Firma registrada; falta finalizar el proceso multilateral',
      };
    }
  }

  async reconcile(pendingRef: string, _command: SignCommand): Promise<ReconcileResult> {
    const { state, signedPdf } = await this.client.status(pendingRef);
    if (state === 'FAILED') return { status: 'failed', reason: 'El proceso multilateral falló' };
    if (state === 'COMPLETED') return completed(signedPdf);

    // Sigue sin finalizar: se reintenta el cierre.
    try {
      const finalized = await this.client.finalize(pendingRef);
      return completed(finalized.signedPdf);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      return { status: 'pending' };
    }
  }
}

function completed(signedPdf: Buffer | undefined): ReconcileResult {
  return signedPdf
    ? { status: 'completed', signedPdf, signatureHash: sha256(signedPdf) }
    : { status: 'completed' };
}
