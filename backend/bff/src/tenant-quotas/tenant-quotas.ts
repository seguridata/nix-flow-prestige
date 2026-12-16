import { BadRequestException } from '@nestjs/common';

/** Clave de `Policy` con las cuotas del tenant. Sin fila (o sin un campo) = sin límite en ese rubro. */
export const TENANT_QUOTAS_KEY = 'tenant.quotas';

export interface TenantQuotas {
  /** Membresías activas (usuarios del tenant). */
  maxMembers?: number;
  /** Solicitudes de firma creadas por mes calendario (UTC). */
  maxSignatureRequestsPerMonth?: number;
  /** Bytes de documentos y anexos guardados (suma de `Document.sizeBytes`). */
  maxStorageBytes?: number;
}

const FIELDS = ['maxMembers', 'maxSignatureRequestsPerMonth', 'maxStorageBytes'] as const;

/** Valida el valor de la política: solo esos campos, enteros ≥ 0 (0 = nada permitido). */
export function parseTenantQuotas(value: unknown): TenantQuotas {
  if (value === null || value === undefined) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('tenant.quotas debe ser un objeto');
  const out: TenantQuotas = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!(FIELDS as readonly string[]).includes(key)) {
      throw new BadRequestException(`tenant.quotas: campo desconocido ${key} (válidos: ${FIELDS.join(', ')})`);
    }
    if (raw === null) continue;
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
      throw new BadRequestException(`tenant.quotas.${key} debe ser un entero mayor o igual que 0`);
    }
    out[key as (typeof FIELDS)[number]] = raw;
  }
  return out;
}

/** Primer instante del mes calendario (UTC) de `now`. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
