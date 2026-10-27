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
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { PageQueryDto } from '../common/pagination';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

const METHODS = ['DIGITAL', 'AUTOGRAFA', 'BIOMETRICA', 'ACCEPT', 'PASSKEY', 'MULTILATERAL'] as const;
const ORDERS = ['SECUENCIAL', 'PARALELO'] as const;
const ROLES = ['FIRMANTE', 'REVISOR'] as const;
const KYC_POLICIES = ['NONE', 'ONCE', 'EVERY_SIGN'] as const;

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

  @IsOptional() @IsInt() @Min(1) @Max(2160)
  slaHours?: number;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => SignerInputDto)
  signers!: SignerInputDto[];

  @IsOptional() @Transform(toBool) @IsBoolean()
  requirePasskey?: boolean;

  @IsOptional() @IsIn(KYC_POLICIES)
  kycPolicy?: (typeof KYC_POLICIES)[number];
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

  /** MULTILATERAL — certificado en PEM, en base64 (≤ 16 KB de PEM). */
  @IsOptional() @IsString() @MaxLength(22_000) @IsBase64()
  multilateralCertificate?: string;

  /** MULTILATERAL — llave privada en PEM, en base64 (≤ 16 KB de PEM). Nunca se guarda ni se registra. */
  @IsOptional() @IsString() @MaxLength(22_000) @IsBase64()
  multilateralPrivateKey?: string;

  /** MULTILATERAL — contraseña de la llave. Nunca se guarda ni se registra. */
  @IsOptional() @IsString() @MaxLength(256)
  multilateralPassword?: string;
}

/** Material de firma MULTILATERAL tal como lo espera el servicio; `undefined` si faltan certificado o llave. */
export function multilateralFrom(
  body: Pick<SignActionDto, 'multilateralCertificate' | 'multilateralPrivateKey' | 'multilateralPassword'>,
): { certificate: string; privateKey: string; password?: string } | undefined {
  if (!body.multilateralCertificate || !body.multilateralPrivateKey) return undefined;
  return {
    certificate: body.multilateralCertificate,
    privateKey: body.multilateralPrivateKey,
    password: body.multilateralPassword,
  };
}

/** Carga de firma para el servicio: campos explícitos, sin copiar los campos planos del material. */
export function toSignPayload(body: SignActionDto) {
  return {
    method: body.method,
    biometricSessionId: body.biometricSessionId,
    passkeyAssertionId: body.passkeyAssertionId,
    consentAccepted: body.consentAccepted,
    multilateral: multilateralFrom(body),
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

/** Sprint 5 — plantilla de envelope: defaults reutilizables de order/kycPolicy/métodos. */
export class EnvelopeTemplateDto {
  @IsString() @MinLength(1) @MaxLength(160)
  name!: string;

  @IsOptional() @IsIn(ORDERS)
  order?: (typeof ORDERS)[number];

  @IsOptional() @IsIn(KYC_POLICIES)
  kycPolicy?: (typeof KYC_POLICIES)[number];

  @IsArray() @ArrayMinSize(1) @IsIn(METHODS, { each: true })
  allowedMethods!: (typeof METHODS)[number][];

  @IsOptional() @Transform(toBool) @IsBoolean()
  requirePasskey?: boolean;

  @IsOptional() @IsInt() @Min(1) @Max(2160)
  slaHours?: number;
}
