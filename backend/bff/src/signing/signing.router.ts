import { BadRequestException, Injectable } from '@nestjs/common';
import type { SignatureMethod } from '@prisma/client';
import { AcceptSignerAdapter } from './accept.adapter';
import { AutographSignerAdapter } from './autograph.adapter';
import { BiometricSignerAdapter } from './biometric.adapter';
import { DigitalSignerAdapter } from './digital.adapter';
import {
  MULTILATERAL_CLOSE_PREFIX,
  MultilateralSignerAdapter,
  type MultilateralBeginCommand,
  type MultilateralBeginResult,
} from './multilateral.adapter';
import { PasskeySignerAdapter } from './passkey.adapter';
import { SshSignerAdapter } from './ssh.adapter';
import { OneTimeCertSignerAdapter } from './one-time-cert.adapter';
import { VideoSignerAdapter } from './video.adapter';
import type {
  ReconcileResult,
  SignCommand,
  SignResult,
  SignerAdapter,
  VerifyResult,
} from './signer-adapter';

@Injectable()
export class SigningRouter {
  private readonly byMethod: Record<SignatureMethod, SignerAdapter>;

  private readonly multilateral: MultilateralSignerAdapter;

  constructor(
    digital: DigitalSignerAdapter,
    autograph: AutographSignerAdapter,
    biometric: BiometricSignerAdapter,
    accept: AcceptSignerAdapter,
    passkey: PasskeySignerAdapter,
    multilateral: MultilateralSignerAdapter,
    ssh: SshSignerAdapter,
    oneTimeCert: OneTimeCertSignerAdapter,
    video: VideoSignerAdapter,
  ) {
    this.multilateral = multilateral;
    this.byMethod = {
      DIGITAL: digital,
      AUTOGRAFA: autograph,
      BIOMETRICA: biometric,
      ACCEPT: accept,
      PASSKEY: passkey,
      MULTILATERAL: multilateral,
      SSH: ssh,
      CERTIFICADO_UNICO: oneTimeCert,
      VIDEOFIRMA: video,
    };
  }

  /** MULTILATERAL, paso 1: pide al servicio el hash que el navegador debe firmar. */
  multilateralBegin(command: MultilateralBeginCommand): Promise<MultilateralBeginResult> {
    return this.multilateral.begin(command);
  }

  /** Cierra el proceso remoto de la firma avanzada al terminar la solicitud con otro método. */
  multilateralClose(processId: string, signatureRequestId: string, tenantId: string) {
    return this.multilateral.closeForRequest(processId, signatureRequestId, tenantId);
  }

  capabilities() {
    return (Object.keys(this.byMethod) as SignatureMethod[]).map((method) => ({
      method,
      ...this.byMethod[method].capabilities(),
    }));
  }

  sign(command: SignCommand): Promise<SignResult> {
    const adapter = this.byMethod[command.method];
    if (!adapter) throw new BadRequestException(`Método ${command.method} no soportado`);
    return adapter.sign(command);
  }

  /** Fase B — consulta el estado de una firma `pending` del método dado. */
  async reconcile(
    method: SignatureMethod,
    pendingRef: string,
    command: SignCommand,
  ): Promise<ReconcileResult> {
    // El cierre remoto pendiente lo resuelve la firma avanzada aunque el firmante haya usado otro método.
    const adapter = pendingRef.startsWith(MULTILATERAL_CLOSE_PREFIX) ? this.multilateral : this.byMethod[method];
    if (!adapter?.reconcile) return { status: 'failed', reason: `El método ${method} no soporta reconciliación` };
    return adapter.reconcile(pendingRef, command);
  }

  /** Verifica la firma criptográfica embebida en un PDF (hoy: PAdES/DIGITAL). */
  async verifyPdf(pdfBytes: Buffer): Promise<VerifyResult> {
    const digital = this.byMethod.DIGITAL;
    return digital.verify
      ? digital.verify(pdfBytes)
      : { valid: false, reason: 'Sin verificador disponible', signatures: 0 };
  }
}
