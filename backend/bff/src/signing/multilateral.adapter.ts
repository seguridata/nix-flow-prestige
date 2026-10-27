import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger } from '@nestjs/common';
import { MultilateralClient } from './multilateral/multilateral.client';
import { MultilateralLedger, type RegisteredSignature } from './multilateral/multilateral.ledger';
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
 *
 * La firma corre dentro de la transacción de firma, que puede hacer rollback después de que el servicio ya
 * registró algo. Por eso el proceso remoto y cada firma registrada se anotan en el `MultilateralLedger`
 * (fuera de la transacción): un reintento retoma desde ahí y no registra la firma dos veces.
 */
@Injectable()
export class MultilateralSignerAdapter implements SignerAdapter {
  readonly method = 'MULTILATERAL' as const;
  private readonly log = new Logger(MultilateralSignerAdapter.name);

  constructor(
    private readonly client: MultilateralClient,
    private readonly ledger: MultilateralLedger,
  ) {}

  capabilities() {
    return this.client.isConfigured()
      ? { configured: true, reason: 'Firma con certificado propio del firmante contra el servicio multilateral de SeguriData.' }
      : { configured: false, reason: 'Falta configurar MULTILATERAL_BASE_URL, MULTILATERAL_USER y MULTILATERAL_PASSWORD.' };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    if (!command.multilateral) {
      throw new BadRequestException({
        error: 'MULTILATERAL_MATERIAL_REQUIRED',
        message: 'La firma multilateral exige certificado, llave privada y, si la llave está cifrada, su contraseña',
      });
    }

    // Se valida el material antes de tocar el servicio: un material inválido no crea procesos.
    const material = parseSigningMaterial({
      certificatePem: command.multilateral.certificatePem,
      privateKeyPem: command.multilateral.privateKeyPem,
      password: command.multilateral.password,
    });

    const prior = await this.ledger.registered(command.signatureRequestId, command.signerId);
    let signature: RegisteredSignature;
    if (prior) {
      // Reintento: el servicio ya tiene esta firma (el rollback fue solo local). No se registra otra vez.
      signature = prior;
      this.log.log(`Firma multilateral de ${command.signerId} ya registrada (proceso ${prior.processId}); se retoma`);
    } else {
      let processId = command.multilateralProcessId;
      if (processId) {
        await this.assertOpen(processId);
      } else {
        processId = (await this.client.createProcess(`${command.documentId}.pdf`, command.pdfBytes)).processId;
        // Apenas existe, se anota fuera de la transacción: un rollback no debe dejarlo huérfano.
        await this.ledger.recordProcess(command.signatureRequestId, command.tenantId, processId);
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
      signature = { processId, signatureHash: sha256(pkcs7), pkcs7: pkcs7.toString('base64'), certificate };
      await this.ledger.recordRegistered({
        signatureRequestId: command.signatureRequestId,
        signerId: command.signerId,
        ...signature,
      });
      this.log.log(`Firma multilateral registrada por ${command.signerId} (proceso ${processId})`);
    }

    const base: SignResult = {
      algorithm: 'SHA256withRSA · PKCS#7 desprendido (firma multilateral)',
      provider: 'seguridata-multilateral',
      signatureHash: signature.signatureHash,
      certificate: signature.certificate,
      multilateralProcessId: signature.processId,
    };
    if (!command.isLastSigner) return base;

    // Sin el PDF firmado del servicio no hay nada que guardar: la firma no se da por concluida, se deja pendiente.
    const signedPdf = await this.signedPdf(signature.processId);
    if (signedPdf) return { ...base, signedPdf };
    this.log.warn(`El proceso ${signature.processId} no entregó el PDF firmado; queda pendiente de reconciliar`);
    return {
      ...base,
      pending: true,
      pendingRef: signature.processId,
      detail: 'Firma registrada; falta el PDF firmado del proceso multilateral',
    };
  }

  async reconcile(pendingRef: string, _command: SignCommand): Promise<ReconcileResult> {
    const { state, signedPdf } = await this.client.status(pendingRef);
    if (state === 'FAILED') return { status: 'failed', reason: 'El proceso multilateral falló' };
    if (state === 'COMPLETED') return signedPdf ? completed(signedPdf) : { status: 'pending' };

    // Sigue sin finalizar: se reintenta el cierre.
    const finalized = await this.signedPdf(pendingRef);
    return finalized ? completed(finalized) : { status: 'pending' };
  }

  /** Un proceso cerrado o fallido ya no admite firmas nuevas. */
  private async assertOpen(processId: string): Promise<void> {
    const { state } = await this.client.status(processId);
    if (state === 'FAILED') {
      throw new ConflictException({
        error: 'MULTILATERAL_PROCESS_FAILED',
        message: 'El proceso de firma multilateral de esta solicitud falló; pide a quien envió el documento que lo revise',
      });
    }
    if (state === 'COMPLETED') {
      throw new ConflictException({
        error: 'MULTILATERAL_PROCESS_CLOSED',
        message: 'El proceso de firma multilateral de esta solicitud ya terminó y no admite más firmas',
      });
    }
  }

  /**
   * Finaliza el proceso y devuelve el PDF firmado. Si `finalize` falla o no lo trae (por ejemplo porque ya se
   * había finalizado en un intento anterior), se consulta el estado: un proceso COMPLETED puede traerlo.
   */
  private async signedPdf(processId: string): Promise<Buffer | undefined> {
    try {
      const { signedPdf } = await this.client.finalize(processId);
      if (signedPdf) return signedPdf;
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
    }
    try {
      const status = await this.client.status(processId);
      if (status.state === 'COMPLETED') return status.signedPdf;
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
    }
    return undefined;
  }
}

function completed(signedPdf: Buffer): ReconcileResult {
  return { status: 'completed', signedPdf, signatureHash: sha256(signedPdf) };
}
