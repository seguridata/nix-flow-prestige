import {
  ArrayNotEmpty,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { CORRECTION_ITEMS, type CorrectionItem } from './review-policy';

const KINDS = ['EMPLEADO', 'PROVEEDOR', 'CLIENTE'] as const;

export class CreateOnboardingDto {
  @IsOptional()
  @IsIn(KINDS)
  kind?: (typeof KINDS)[number];

  @IsString()
  @MinLength(2)
  @MaxLength(160)
  fullName!: string;

  /** Nombre(s) de pila, apellidos por separado: con ellos el usuario de acceso no depende de adivinar el orden. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  givenNames?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  lastName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  secondLastName?: string;

  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(18)
  curp?: string;

  @IsOptional()
  @IsString()
  @MaxLength(13)
  rfc?: string;

  /** El titular aceptó el texto de datos sensibles. La casilla no puede ir marcada por defecto. */
  @IsBoolean()
  @Equals(true, {
    message: 'Se requiere el consentimiento expreso y por escrito del titular para tratar datos biométricos (LFPDPPP).',
  })
  biometricConsent!: boolean;
}

export class BiometricConsentDto {
  @IsBoolean()
  @Equals(true, {
    message: 'Se requiere el consentimiento expreso y por escrito del titular para tratar datos biométricos (LFPDPPP).',
  })
  biometricConsent!: boolean;
}

export class OnboardingActionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  /** M16 — RH puede rechazar explícitamente la verificación de la INE. */
  @IsOptional()
  @IsBoolean()
  approve?: boolean;
}

/** `updatedAt` del alta que la persona tenía en pantalla: si cambió después, la decisión se rechaza con 409. */
export class DecisionDto {
  @IsOptional()
  @IsISO8601()
  seenUpdatedAt?: string;
}

/** Rechazo de la mesa de control, o revocación de una identidad habilitada. El motivo (≥ 10) lo valida el servicio. */
export class RejectOnboardingDto extends DecisionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class RequestCorrectionDto extends DecisionDto {
  @IsArray()
  @ArrayNotEmpty({ message: 'Indica qué se debe corregir' })
  @ArrayUnique()
  @IsIn(CORRECTION_ITEMS, { each: true })
  items!: CorrectionItem[];

  @IsString()
  @MaxLength(2000)
  notes!: string;
}

/** Devolver el alta a revisión sin cambiar nada de lo pedido, con la explicación. */
export class ResubmitOnboardingDto {
  @IsString()
  @MaxLength(2000)
  notes!: string;
}

export class EnableOnboardingDto extends DecisionDto {
  /** Quien aprueba declara que cotejó la INE: equivale a verificarla en el mismo paso. */
  @IsOptional()
  @IsBoolean()
  ineReviewed?: boolean;

  /** Anular un resultado biométrico NO aprobado. Exige `notes` (≥ 10 caracteres) y queda auditado. */
  @IsOptional()
  @IsBoolean()
  override?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class AttachIneDto {
  @IsIn(['front', 'back'])
  part!: 'front' | 'back';
}

/** Corrección de datos de un alta abierta. Todo es opcional; solo cambia lo que llega. El usuario de acceso no cambia. */
export class UpdateOnboardingDto {
  @IsOptional()
  @IsIn(KINDS)
  kind?: (typeof KINDS)[number];

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  fullName?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  /** Cadena vacía borra el dato. */
  @IsOptional()
  @IsString()
  @MaxLength(18)
  curp?: string;

  /** Cadena vacía borra el dato. */
  @IsOptional()
  @IsString()
  @MaxLength(13)
  rfc?: string;
}
