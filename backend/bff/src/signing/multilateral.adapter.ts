import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger } from '@nestjs/common';
import { parseCertificate } from './multilateral/certificate-info';
import { checkRevocation } from './revocation/ocsp';

const derToPem = (b64: string) => `-----BEGIN CERTIFICATE-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
import { MultilateralClient } from './multilateral/multilateral.client';
import { MultilateralLedger, type RegisteredSignature } from './multilateral/multilateral.ledger';
import { verifyDetachedPkcs7 } from './multilateral/pkcs7-verify';
import { nom151Proof } from './multilateral/nom151';
import type { ReconcileResult, SignCommand, SignProof, SignResult, SignerAdapter, SignedCertificate } from './signer-adapter';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** El hash pedido al servicio vale este tiempo: pasado, hay que volver a pedirlo (`begin`). */
export const MULTILATERAL_BEGIN_TTL_MS = 15 * 60_000;

/** Pedir el hash: lo que el navegador manda es solo el certificado PÚBLICO. */
export interface MultilateralBeginCommand {
  signatureRequestId: string;
  tenantId: string;
  signerId: string;
  documentId: string;
  /** Certificado público en PEM. */
  certificatePem: string;
  /** Proceso remoto de la solicitud, si ya existe. */
  multilateralProcessId?: string;
  /** Firmantes de la solicitud: el servicio lo pide al crear el proceso remoto. */
  totalSigners: number;
  /** Carga el PDF actual; solo se invoca si hay que crear el proceso remoto. */
  loadPdf: () => Promise<Buffer>;
}

export type MultilateralBeginResult = { registered: true } | { hash: string };

const conflict = (error: string, message: string) => new ConflictException({ error, message });

/**
 * `pendingRef` del firmante que terminó la solicitud con otro método mientras el cierre remoto quedó pendiente. El
 * reconciliador lo manda a este adaptador aunque el método usado no sea MULTILATERAL.
 */
export const MULTILATERAL_CLOSE_PREFIX = 'multilateral-close:';
const processIdOf = (ref: string) => (ref.startsWith(MULTILATERAL_CLOSE_PREFIX) ? ref.slice(MULTILATERAL_CLOSE_PREFIX.length) : ref);

/**
 * MULTILATERAL — firma digital con certificado propio del firmante contra el servicio multilateral de SeguriData.
 * La firma la hace el NAVEGADOR: la llave y la contraseña nunca llegan al BFF. El flujo son dos llamadas:
 *  1. `begin`: el navegador manda su certificado público; el BFF pide el hash al servicio y lo devuelve.
 *  2. `sign`: el navegador firma ese hash y manda el PKCS#7; el BFF comprueba que corresponde al hash que él pidió y
 *     al certificado, lo registra en el servicio y, si es el último firmante, finaliza el proceso.
 *
 * La firma corre dentro de la transacción de firma, que puede hacer rollback después de que el servicio ya registró
 * algo. Por eso el proceso, el hash pedido y cada firma registrada se anotan en el `MultilateralLedger` (fuera de la
 * transacción): un reintento retoma desde ahí y no registra la firma dos veces.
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

  /** Paso 1: pide al servicio el hash que el navegador debe firmar. Idempotente con el mismo certificado. */
  async begin(command: MultilateralBeginCommand): Promise<MultilateralBeginResult> {
    if (await this.ledger.registered(command.signatureRequestId, command.signerId, command.tenantId)) return { registered: true };

    const certificate = parseCertificate(command.certificatePem);

    const prior = await this.ledger.begun(command.signatureRequestId, command.signerId, command.tenantId);
    const fresh = prior ? Date.now() - prior.begunAt.getTime() < MULTILATERAL_BEGIN_TTL_MS : false;
    if (prior && fresh) {
      // Mismo certificado (se compara completo, no solo el serial): doble clic o reintento, se devuelve el hash
      // guardado. Otro certificado: se bloquea para no dar de alta un firmante fantasma en el proceso remoto
      // (se libera al caducar el hash).
      if (prior.certificateDer === certificate.certificateDer.toString('base64')) return { hash: prior.hash };
      throw conflict(
        'MULTILATERAL_CERTIFICATE_CHANGED',
        'Ya pediste firmar con otro certificado; espera unos minutos o firma con el mismo',
      );
    }

    let processId = prior?.processId ?? command.multilateralProcessId;
    if (processId) {
      await this.assertOpen(processId);
    } else {
      const created = (await this.client.createProcess(`${command.documentId}.pdf`, await command.loadPdf(), command.totalSigners)).processId;
      // Apenas existe se anota fuera de la transacción; si otra petición se adelantó, se usa su proceso.
      processId = await this.ledger.recordProcess(command.signatureRequestId, command.tenantId, created);
    }

    const hash = await this.client.getHash(processId, certificate.certificateDer);
    const signed: SignedCertificate = {
      serialNumber: certificate.serialNumber,
      subject: certificate.subject,
      issuer: certificate.issuer,
      notBefore: certificate.notBefore,
      notAfter: certificate.notAfter,
    };
    await this.ledger.recordBegun({
      signatureRequestId: command.signatureRequestId,
      signerId: command.signerId,
      tenantId: command.tenantId,
      processId,
      hash: hash.toString('hex'),
      certificateDer: certificate.certificateDer.toString('base64'),
      certificate: signed,
    });
    return { hash: hash.toString('hex') };
  }

  /** Paso 2: registra la firma que hizo el navegador (o retoma una ya registrada tras un rollback local). */
  async sign(command: SignCommand): Promise<SignResult> {
    let signature: RegisteredSignature;
    const prior = await this.ledger.registered(command.signatureRequestId, command.signerId, command.tenantId);
    if (prior) {
      signature = prior;
      this.log.log(`Firma multilateral de ${command.signerId} ya registrada (proceso ${prior.processId}); se retoma`);
    } else {
      signature = await this.register(command);
    }

    const base: SignResult = {
      algorithm: 'SHA256withRSA · PKCS#7 desprendido (firma avanzada)',
      provider: 'seguridata-multilateral',
      signatureHash: signature.signatureHash,
      certificate: signature.certificate,
      multilateralProcessId: signature.processId,
      ...(signature.certificateDer ? { revocation: await checkRevocation(derToPem(signature.certificateDer)) } : {}),
    };
    if (!command.isLastSigner) return base;

    // Sin el PDF firmado del servicio no hay nada que guardar: la firma no se da por concluida, se deja pendiente.
    const closed = await this.closeProcess(signature.processId);
    if (closed) return { ...base, signedPdf: closed.signedPdf, ...(closed.proofs.length ? { proofs: closed.proofs } : {}) };
    this.log.warn(`El proceso ${signature.processId} no entregó el PDF firmado; queda pendiente de reconciliar`);
    return {
      ...base,
      pending: true,
      pendingRef: signature.processId,
      detail: 'Firma registrada; falta el PDF firmado del proceso multilateral',
    };
  }

  /**
   * Cierra el proceso remoto cuando la solicitud termina con un firmante de OTRO método (aceptar, passkey, biometría…).
   * Sin ninguna firma avanzada registrada no se cierra (`skipped`): alguien pidió su hash y luego firmó con otro
   * método, y cerrar entregaría un PDF del servicio sin firmas que reemplazaría el nuestro. `undefined` = el servicio
   * no entregó el PDF (fallo HTTP o cierre sin PDF): la solicitud se queda pendiente de reconciliar.
   */
  async closeForRequest(
    processId: string,
    signatureRequestId: string,
    tenantId: string,
  ): Promise<{ skipped: true } | { signedPdf: Buffer; proofs: SignProof[] } | undefined> {
    if (!(await this.ledger.hasRegistered(signatureRequestId, tenantId))) {
      this.log.log(`Proceso ${processId} sin firmas avanzadas registradas: no se cierra`);
      return { skipped: true };
    }
    return this.closeProcess(processId);
  }

  async reconcile(rawRef: string, _command: SignCommand): Promise<ReconcileResult> {
    const pendingRef = processIdOf(rawRef);
    const { state } = await this.client.status(pendingRef);
    if (state === 'FAILED') return { status: 'failed', reason: 'El proceso multilateral falló' };

    // Sin finalizar se reintenta el cierre; ya cerrado, `finalize` devuelve de nuevo el PDF firmado.
    const closed = await this.closeProcess(pendingRef);
    if (!closed) return { status: 'pending' };
    return {
      status: 'completed',
      signedPdf: closed.signedPdf,
      signatureHash: sha256(closed.signedPdf),
      ...(closed.proofs.length ? { proofs: closed.proofs } : {}),
    };
  }

  /** Verifica el PKCS#7 contra el hash pedido y lo registra en el servicio. */
  private async register(command: SignCommand): Promise<RegisteredSignature> {
    const begun = await this.ledger.begun(command.signatureRequestId, command.signerId, command.tenantId);
    if (!begun) {
      throw conflict('MULTILATERAL_NOT_BEGUN', 'Primero hay que pedir el hash a firmar con tu certificado');
    }
    if (Date.now() - begun.begunAt.getTime() >= MULTILATERAL_BEGIN_TTL_MS) {
      throw conflict('MULTILATERAL_HASH_STALE', 'El hash a firmar caducó; vuelve a pedirlo y firma de nuevo');
    }
    const pkcs7 = command.multilateral?.pkcs7;
    if (!pkcs7?.length) {
      throw new BadRequestException({ error: 'MULTILATERAL_PKCS7_REQUIRED', message: 'Falta la firma del hash' });
    }

    // La firma debe ser sobre el hash que el BFF pidió y del certificado que se anunció: se comprueba antes de llamar.
    verifyDetachedPkcs7(pkcs7, Buffer.from(begun.hash, 'hex'), Buffer.from(begun.certificateDer, 'base64'));
    await this.assertOpen(begun.processId);

    try {
      await this.client.registerSignature(begun.processId, {
        // Serial del certificado en hexadecimal: el servicio lo acepta así (probado con un certificado del SAT de
        // 20 bytes); en decimal ese mismo serial mide 48 dígitos y lo rechaza por longitud.
        serial: begun.certificate.serialNumber.toUpperCase(),
        pkcs7,
        name: 'Firma.pdf',
      });
    } catch (error) {
      // El servicio rechazó la firma: lo más probable es un hash que ya no vale; se repite desde `begin`.
      if (error instanceof HttpException && (error.getResponse() as { error?: string })?.error === 'MULTILATERAL_REJECTED') {
        await this.ledger.discardBegun(command.signatureRequestId, command.signerId, command.tenantId);
        throw conflict('MULTILATERAL_HASH_STALE', 'El servicio rechazó la firma; vuelve a pedir el hash y firma de nuevo');
      }
      throw error;
    }

    const signature: RegisteredSignature = {
      processId: begun.processId,
      signatureHash: sha256(pkcs7),
      pkcs7: pkcs7.toString('base64'),
      certificate: begun.certificate,
      certificateDer: begun.certificateDer,
    };
    await this.ledger.recordRegistered({ signatureRequestId: command.signatureRequestId, signerId: command.signerId, tenantId: command.tenantId, ...signature });
    this.log.log(`Firma multilateral registrada por ${command.signerId} (proceso ${begun.processId})`);
    return signature;
  }

  /** Un proceso cerrado o fallido ya no admite firmas nuevas. */
  private async assertOpen(processId: string): Promise<void> {
    const { state } = await this.client.status(processId);
    if (state === 'FAILED') {
      throw conflict(
        'MULTILATERAL_PROCESS_FAILED',
        'El proceso de firma multilateral de esta solicitud falló; pide a quien envió el documento que lo revise',
      );
    }
    if (state === 'COMPLETED') {
      throw conflict('MULTILATERAL_PROCESS_CLOSED', 'El proceso de firma multilateral de esta solicitud ya terminó y no admite más firmas');
    }
  }

  /**
   * Finaliza el proceso y devuelve el PDF firmado y, si viene y verifica, la constancia NOM-151 como prueba.
   * `finalize` es repetible: sobre un proceso ya cerrado devuelve las mismas evidencias, así que un reintento tras un
   * fallo vuelve a traerlas. Un fallo HTTP o un cierre sin PDF quedan pendientes. Una constancia ausente o que no
   * verifica no detiene la firma (el PDF ya trae las firmas): se registra en el log y no se guarda.
   */
  private async closeProcess(processId: string): Promise<{ signedPdf: Buffer; proofs: SignProof[] } | undefined> {
    let finalized: { signedPdf?: Buffer; nom151?: Buffer };
    try {
      finalized = await this.client.finalize(processId);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      return undefined;
    }
    const { signedPdf, nom151 } = finalized;
    if (!signedPdf) return undefined;
    if (!nom151) {
      this.log.warn(`El proceso ${processId} cerró sin constancia NOM-151`);
      return { signedPdf, proofs: [] };
    }
    const outcome = nom151Proof(nom151, createHash('sha256').update(signedPdf).digest(), processId);
    if ('rejected' in outcome) {
      this.log.warn(`Constancia NOM-151 del proceso ${processId} descartada: ${outcome.rejected}`);
      return { signedPdf, proofs: [] };
    }
    return { signedPdf, proofs: [outcome.proof] };
  }
}
