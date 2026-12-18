import type { SignatureMethod } from '@prisma/client';
import type { RevocationResult } from './revocation/ocsp';

export interface SignatureFieldRect {
  page: number;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
}

export interface SignedCertificate {
  serialNumber: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
}

export interface SignCommand {
  method: SignatureMethod;
  signerId: string;
  signerName?: string;
  documentId: string;
  /** Nombre del documento (para constancias legibles, p. ej. la de la firma biométrica). */
  documentTitle?: string | null;
  /** Tenant del documento — lo necesita PasskeySignerAdapter para `consume()`. */
  tenantId: string;
  /** La `SignatureRequest` de esta ceremonia — una PasskeyAssertion está atada a una, no a un documento en general. */
  signatureRequestId: string;
  /** SHA-256 (hex) del PDF actual en claro. */
  documentHash: string;
  /** Bytes del PDF actual. Los adaptadores que incrustan firma devuelven `signedPdf`. */
  pdfBytes: Buffer;
  /** Trazo autógrafo (PNG). Bytes, nunca base64. */
  signatureImage?: Buffer;
  /** Recuadro donde pintar la apariencia visible de la firma. */
  field?: SignatureFieldRect;
  biometricSessionId?: string;
  /** Verificación WebAuthn ya resuelta en `/passkey/finish`, pendiente de consumir. */
  passkeyAssertionId?: string;
  /** Sesión de firma: credencial de la passkey ya verificada para el lote (el método PASSKEY no gasta nada). */
  passkeySessionCredentialId?: string;
  /**
   * MULTILATERAL: el PKCS#7 que firmó el NAVEGADOR sobre el hash que pidió `begin`. Es público; el BFF nunca recibe la
   * llave ni la contraseña. Puede faltar si la firma ya está registrada en el servicio (retoma tras un rollback local).
   */
  multilateral?: { pkcs7?: Buffer };
  /** MULTILATERAL: este firmante es el último pendiente, así que tras firmar se finaliza el proceso. */
  isLastSigner?: boolean;
  /** Por dónde actúa el firmante: sesión interna (Keycloak) o enlace público de un solo uso. */
  channel?: 'session' | 'link';
  /** SSH: contenido completo del `.sig` que produjo `ssh-keygen -Y sign`. */
  sshSignature?: string;
  /** VIDEOFIRMA: reto de frase ya grabado, transcrito y verificado. */
  videoChallengeId?: string;
  /** AUTÓGRAFA: trazo dinámico (`prestige-dynsig/v1`, JSON) capturado junto al PNG. */
  dynamicSignature?: string;
  /** Verificaciones de identidad ya gastadas en ESTE paso (p. ej. `OTP:EMAIL`, `PASSKEY`). */
  verifiedBy?: string[];
}

/** Prueba de ceremonia que el orquestador guarda en la transacción de la firma y entra al manifiesto. */
export interface SignProof {
  kind: 'SSH_SIGNATURE' | 'DYNAMIC_SIGNATURE' | 'ONE_TIME_CERTIFICATE' | 'VIDEO_SIGNATURE' | 'NOM151_CONSTANCIA' | 'BIOMETRIC_SIGNATURE';
  data: Record<string, unknown>;
  objectKey?: string;
  enc?: unknown;
  sha256?: string;
}

export interface SignResult {
  algorithm: string;
  provider: string;
  /** Hash que identifica la firma en la evidencia (SHA-256 del PDF firmado o de la operación). */
  signatureHash: string;
  /** PDF con la firma incrustada (DIGITAL: PAdES; AUTÓGRAFA: trazo sellado). */
  signedPdf?: Buffer;
  /** Certificado del firmante (DIGITAL). Es público; se guarda en la evidencia. */
  certificate?: SignedCertificate;
  /** Estado de revocación del certificado al firmar (respuesta OCSP firmada, o el motivo de que no la haya). */
  revocation?: RevocationResult;
  /** Firma iniciada pero no concluida (2FA / biometría / firma asíncrona). */
  pending?: boolean;
  /** Referencia opaca de la operación pendiente para reconciliar más tarde. */
  pendingRef?: string;
  /** MULTILATERAL: proceso remoto de la solicitud, para guardarlo en ella. */
  multilateralProcessId?: string;
  detail?: string;
  /** Pruebas de ceremonia para el manifiesto (SSH, trazo dinámico, certificado de un solo uso, videofirma). */
  proofs?: SignProof[];
}

/** Resultado de reconciliar una firma que quedó `pending`. */
export interface ReconcileResult {
  status: 'completed' | 'failed' | 'pending';
  signedPdf?: Buffer;
  signatureHash?: string;
  certificate?: SignedCertificate;
  reason?: string;
  /** Pruebas para el manifiesto al completar (p. ej. la constancia NOM-151 de la firma multilateral). */
  proofs?: SignProof[];
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
  /** Nº de firmas criptográficas encontradas en el PDF. */
  signatures: number;
}

/**
 * Contrato común de los tres métodos de firma (M09). `sign` es obligatorio;
 * `verify` lo implementan los que incrustan una firma criptográfica
 * verificable (DIGITAL). Añadir un método nuevo no debe tocar el workflow
 * ni el portal.
 */
export interface SignerAdapter {
  readonly method: SignatureMethod;
  capabilities(): { configured: boolean; reason?: string };
  sign(command: SignCommand): Promise<SignResult>;
  verify?(pdfBytes: Buffer): Promise<VerifyResult>;
  /** Consulta el estado de una firma `pending` (lo implementan los métodos asíncronos). */
  reconcile?(pendingRef: string, command: SignCommand): Promise<ReconcileResult>;
}
