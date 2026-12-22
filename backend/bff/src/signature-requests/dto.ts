import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBase64,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateBy,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { PageQueryDto } from '../common/pagination';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

const METHODS = ['DIGITAL', 'AUTOGRAFA', 'BIOMETRICA', 'ACCEPT', 'PASSKEY', 'MULTILATERAL', 'SSH', 'CERTIFICADO_UNICO', 'VIDEOFIRMA'] as const;
const ORDERS = ['SECUENCIAL', 'PARALELO'] as const;
const ROLES = ['FIRMANTE', 'REVISOR'] as const;
const OTP_CHANNELS = ['NONE', 'EMAIL', 'TOTP'] as const;
/** Límite para firmar: hasta 365 días (la UI lo pide en horas o en días y lo manda en horas). */
export const MAX_SLA_HOURS = 8760;

/** Regla Y/O (ADR-009): 1-6 pasos, cada uno con 1-6 métodos conocidos. El resto lo valida el servicio. */
const IsMethodRule = () =>
  ValidateBy({
    name: 'isMethodRule',
    validator: {
      validate: (value: unknown) =>
        Array.isArray(value) &&
        value.length >= 1 &&
        value.length <= 6 &&
        value.every(
          (step) =>
            Array.isArray(step) &&
            step.length >= 1 &&
            step.length <= 6 &&
            step.every((m) => (METHODS as readonly unknown[]).includes(m)),
        ),
      defaultMessage: () => 'La regla de métodos debe ser una lista de pasos, cada uno con métodos válidos',
    },
  });

const toBool = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value === 'true' || value === '1' : Boolean(value);

class SignerInputDto {
  @IsString() @MinLength(1) @MaxLength(200)
  signerId!: string;

  @IsOptional() @IsString() @MaxLength(160)
  name?: string;

  @IsOptional() @IsEmail()
  email?: string;

  @IsOptional() @IsIn(ROLES)
  role?: (typeof ROLES)[number];

  /** ADR-009 — pasos Y; en cada paso basta un método. Sin regla: cualquiera de los métodos de la solicitud. */
  @IsOptional() @IsMethodRule()
  methods?: (typeof METHODS)[number][][];
}

export class CreateSignatureRequestDto {
  @IsString() @MinLength(1) @MaxLength(200)
  documentId!: string;

  @IsOptional() @IsString() @MaxLength(200)
  templateId?: string;

  /** Requerido salvo que `templateId` traiga sus propios `allowedMethods`. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @IsIn(METHODS, { each: true })
  methods?: (typeof METHODS)[number][];

  @IsOptional() @IsIn(ORDERS)
  order?: (typeof ORDERS)[number];

  @IsOptional() @IsInt() @Min(1) @Max(MAX_SLA_HOURS)
  slaHours?: number;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => SignerInputDto)
  signers!: SignerInputDto[];

  /** ADR-009 — atajo: la misma regla para todos los firmantes que no traen la suya. */
  @IsOptional() @IsMethodRule()
  signerRule?: (typeof METHODS)[number][][];

  @IsOptional() @Transform(toBool) @IsBoolean()
  requirePasskey?: boolean;

  /** Candado de código antes de cada paso de firma: por correo o de app autenticadora (TOTP). */
  @IsOptional() @IsIn(OTP_CHANNELS)
  otpChannel?: (typeof OTP_CHANNELS)[number];

  /** Exige escanear la INE (frente y reverso) antes de firmar; se guarda como evidencia sin validar. */
  @IsOptional() @Transform(toBool) @IsBoolean()
  requireIdScan?: boolean;

  /** Exige validar la INE con Verificamex (lectura, lista nominal y RENAPO) antes de firmar. */
  @IsOptional() @Transform(toBool) @IsBoolean()
  requireIneValidation?: boolean;

  /** Exige la prueba de vida con Veriff antes de firmar. */
  @IsOptional() @Transform(toBool) @IsBoolean()
  requireLiveness?: boolean;
}

/** Cuerpo de `POST /signature-requests/:id/actions/sign` (multipart o JSON). El firmante sale del token. */
export class SignActionDto {
  @IsIn(METHODS)
  method!: (typeof METHODS)[number];

  @IsOptional() @IsString() @MaxLength(200)
  biometricSessionId?: string;

  @IsOptional() @IsString() @MaxLength(200)
  passkeyAssertionId?: string;

  @IsOptional() @Transform(toBool) @IsBoolean()
  consentAccepted?: boolean;

  /**
   * MULTILATERAL — el PKCS#7 que firmó el NAVEGADOR sobre el hash que dio `.../multilateral/begin`, en base64.
   * La llave y la contraseña nunca llegan al BFF. Puede faltar si la firma ya está registrada (reintento).
   */
  @IsOptional() @IsString() @MaxLength(22_000) @IsBase64()
  multilateralPkcs7?: string;

  /** Candado OTP: verificación ya resuelta en `.../otp/verify`, pendiente de gastar. */
  @IsOptional() @IsString() @MaxLength(200)
  otpVerificationId?: string;

  /** Sesión de firma ya verificada (passkey y código una vez para el lote). Sustituye a los dos de arriba. */
  @IsOptional() @IsString() @MaxLength(200)
  signingSessionId?: string;

  /** SSH: contenido completo del archivo `.sig` de `ssh-keygen -Y sign`. */
  @IsOptional() @IsString() @MaxLength(20_000)
  sshSignature?: string;

  /** VIDEOFIRMA: reto de frase ya grabado y verificado. */
  @IsOptional() @IsString() @MaxLength(200)
  videoChallengeId?: string;

  /** AUTÓGRAFA: trazo dinámico (`prestige-dynsig/v1`) en JSON, junto al PNG. */
  @IsOptional() @IsString() @MaxLength(900_000)
  dynamicSignature?: string;
}

/** Código OTP tecleado por el firmante. `challengeId` solo para el código por correo. */
export class OtpVerifyDto {
  @IsString() @Matches(/^\d{6}$/, { message: 'El código son 6 dígitos' })
  code!: string;

  @IsOptional() @IsString() @MaxLength(200)
  challengeId?: string;
}

/** Abre una sesión de firma para un lote fijo de solicitudes (1..50) del firmante. */
export class OpenSigningSessionDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50)
  @IsString({ each: true }) @MaxLength(200, { each: true })
  signatureRequestIds!: string[];
}

/** Código de la sesión de firma; `channel` solo hace falta si el lote pide correo Y app autenticadora. */
export class SessionOtpVerifyDto extends OtpVerifyDto {
  @IsOptional() @IsIn(['EMAIL', 'TOTP'])
  channel?: 'EMAIL' | 'TOTP';
}

/** Video de la videofirma (multipart: campo `file`) y el reto de frase al que responde. */
/** `POST .../identity/:check/start`: `restart` reabre el enlace alojado si el firmante lo perdió. */
export class IdentityStartDto {
  @IsOptional() @Transform(toBool) @IsBoolean()
  restart?: boolean;
}

export class VideoUploadDto {
  @IsString() @MinLength(1) @MaxLength(200)
  challengeId!: string;
}

/** Cuerpo de `POST .../multilateral/begin`: solo el certificado PÚBLICO del firmante (PEM en base64). */
export class MultilateralBeginDto {
  @IsString() @MaxLength(22_000) @IsBase64()
  certificate!: string;

  /** Obligatorio si la solicitud exige passkey: se comprueba sin gastarla (se gasta al firmar). */
  @IsOptional() @IsString() @MaxLength(200)
  passkeyAssertionId?: string;

  /** Obligatorio si la solicitud exige OTP: se comprueba sin gastarla (se gasta al firmar). */
  @IsOptional() @IsString() @MaxLength(200)
  otpVerificationId?: string;

  /** Sesión de firma ya verificada (passkey y código una vez para el lote). Sustituye a los dos de arriba. */
  @IsOptional() @IsString() @MaxLength(200)
  signingSessionId?: string;

  /** Acepta el consentimiento versionado; sin él debe existir una aceptación previa (no se pide el hash sin consentimiento). */
  @IsOptional() @Transform(toBool) @IsBoolean()
  consentAccepted?: boolean;
}

/** PKCS#7 de MULTILATERAL tal como lo espera el servicio; `undefined` si no viene. */
export function multilateralFrom(body: Pick<SignActionDto, 'multilateralPkcs7'>): { pkcs7: string } | undefined {
  return body.multilateralPkcs7 ? { pkcs7: body.multilateralPkcs7 } : undefined;
}

/** Carga de firma para el servicio: campos explícitos, nunca el cuerpo completo. */
export function toSignPayload(body: SignActionDto) {
  return {
    method: body.method,
    biometricSessionId: body.biometricSessionId,
    passkeyAssertionId: body.passkeyAssertionId,
    consentAccepted: body.consentAccepted,
    multilateral: multilateralFrom(body),
    otpVerificationId: body.otpVerificationId,
    signingSessionId: body.signingSessionId,
    sshSignature: body.sshSignature,
    videoChallengeId: body.videoChallengeId,
    dynamicSignature: body.dynamicSignature,
  };
}

export class PasskeyFinishDto {
  @IsString() @MinLength(1) @MaxLength(200)
  assertionId!: string;

  // La respuesta WebAuthn del navegador no tiene una forma fija que valga la
  // pena describir campo a campo con class-validator: se valida
  // criptográficamente dentro de `PasskeyCeremonyService.finish`, no aquí.
  @IsObject()
  response!: AuthenticationResponseJSON;
}

/**
 * Cuerpo vacío: la IP y el user-agent de la prueba de consentimiento se toman
 * de la conexión en el controller, NUNCA del cliente (serían falsificables).
 */
export class ConsentAcceptDto {}

/** Quita caracteres de control y marcado (<, >) y recorta; vacío => undefined. */
const sanitizeReason = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean === '' ? undefined : clean;
};

/** Cuerpo de `POST /public/links/:token/reject`. El firmante sale del enlace, nunca del cliente. */
export class PublicRejectDto {
  @IsOptional() @Transform(sanitizeReason) @IsString() @MaxLength(500)
  reason?: string;
}

export class RejectDto {
  @IsOptional() @IsString() @MaxLength(2000)
  reason?: string;
}

/** Cuerpo de `POST /signature-requests/:id/actions/resend`: a quién se le manda otra vez su enlace. */
export class ResendInviteDto {
  @IsString() @MinLength(1) @MaxLength(254)
  signerId!: string;
}

export class DelegateDto {
  @IsString() @MinLength(1) @Matches(/^[A-Za-z0-9._@+-]{1,120}$/, { message: 'toSignerId inválido' })
  toSignerId!: string;

  @IsOptional() @IsString() @MaxLength(160)
  toName?: string;
}

export class ListSignatureRequestsQueryDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(200) signerId?: string;
  @IsOptional() @IsString() @MaxLength(40) status?: string;
  @IsOptional() @IsString() @MaxLength(200) documentId?: string;
  @IsOptional() @IsString() @MaxLength(200) requestedBy?: string;
}

/** Sprint 5 — plantilla de envelope: defaults reutilizables de orden, candados y métodos. */
export class EnvelopeTemplateDto {
  @IsString() @MinLength(1) @MaxLength(160)
  name!: string;

  @IsOptional() @IsIn(ORDERS)
  order?: (typeof ORDERS)[number];

  @IsOptional() @IsIn(OTP_CHANNELS)
  otpChannel?: (typeof OTP_CHANNELS)[number];

  @IsOptional() @Transform(toBool) @IsBoolean()
  requireIdScan?: boolean;

  @IsArray() @ArrayMinSize(1) @IsIn(METHODS, { each: true })
  allowedMethods!: (typeof METHODS)[number][];

  @IsOptional() @Transform(toBool) @IsBoolean()
  requirePasskey?: boolean;

  @IsOptional() @IsInt() @Min(1) @Max(MAX_SLA_HOURS)
  slaHours?: number;
}
