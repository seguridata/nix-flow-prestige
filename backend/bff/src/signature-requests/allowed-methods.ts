import { BadRequestException } from '@nestjs/common';
import type { SignatureMethod } from '@prisma/client';

/**
 * La firma avanzada (MULTILATERAL) se combina con todo lo que no deja una firma PAdES en el PDF. Al cerrar el proceso,
 * el servicio remoto devuelve SU PDF: lo reescribe completo (no por actualización incremental) y le incrusta su propio
 * sello. Probado contra el servicio real (dic 2026): un PAdES aplicado antes queda en el archivo pero ya no verifica
 * (la integridad del ByteRange se rompe), y sobre el PDF que entrega el servicio no se puede añadir otro PAdES. Por eso
 * DIGITAL y CERTIFICADO_UNICO quedan fuera; ACEPTAR, PASSKEY, BIOMETRÍA, SSH y VIDEOFIRMA no tocan el PDF, y la
 * AUTÓGRAFA se admite solo antes de abrir el proceso remoto (ver `allowedMethodsForRequest`).
 * Se exige en el servidor para que valga también por API, webhooks y SDK.
 */
export function assertMultilateralCombination(methods: readonly SignatureMethod[]): void {
  if (!methods.includes('MULTILATERAL')) return;
  const pades = methods.filter((m) => PADES_METHODS.includes(m));
  if (pades.length) {
    throw new BadRequestException({
      error: 'MULTILATERAL_WITH_PADES',
      message:
        `La firma avanzada no se puede combinar con ${pades.join(' ni ')}: el PDF final que entrega el servicio de firma ` +
        'avanzada invalida las firmas digitales incrustadas antes y no admite otras después',
      incompatible: pades,
    });
  }
}

/**
 * Métodos que reescriben el PDF con pdf-lib para estamparlo (ver
 * `signing/autograph.adapter.ts` y `signing/pdf-stamp.service.ts`). Una vez que
 * el PDF presentado lleva una firma PAdES, reescribirlo la invalidaría
 * (`VISUAL_STAMP_AFTER_SIGNATURE_UNSUPPORTED`). DIGITAL no cuenta: tras la
 * primera firma PAdES firma de forma incremental y omite la apariencia.
 * BIOMETRICA/ACCEPT/PASSKEY no tocan el PDF.
 */
export const VISUAL_STAMP_METHODS: readonly SignatureMethod[] = ['AUTOGRAFA'];

export const VISUAL_AFTER_DIGITAL_ORDER = 'VISUAL_AFTER_DIGITAL_ORDER';
export const VISUAL_BEFORE_MULTILATERAL = 'VISUAL_BEFORE_MULTILATERAL';

/** Métodos que dejan una firma PAdES en el PDF: la CA interna (DIGITAL) y el certificado de un solo uso. */
export const PADES_METHODS: readonly SignatureMethod[] = ['DIGITAL', 'CERTIFICADO_UNICO'];

interface RequestLike {
  methods: SignatureMethod[];
  /** Proceso remoto de la firma avanzada: existe desde que el primer firmante pidió su hash. */
  multilateralProcessId?: string | null;
  signers: { status: string; usedMethod?: SignatureMethod | null; completedMethods?: SignatureMethod[] | null }[];
}

/**
 * ¿El PDF presentado ya lleva firma PAdES? Se deriva de los Signers ya
 * FIRMADO con un método PAdES (`PADES_METHODS`) para no
 * cargar el PDF desde storage en cada consulta. Con reglas de varios pasos (ADR-009) un firmante aún PENDIENTE
 * pudo haber firmado ya con DIGITAL: cuenta su `completedMethods`.
 */
export function requestHasPadesSignature(request: Pick<RequestLike, 'signers'>): boolean {
  return request.signers.some(
    (s) =>
      (s.status === 'FIRMADO' && !!s.usedMethod && PADES_METHODS.includes(s.usedMethod)) ||
      (s.completedMethods ?? []).some((m) => PADES_METHODS.includes(m)),
  );
}

/**
 * Métodos que el siguiente firmante puede usar HOY sobre el estado actual del PDF:
 * - con firma PAdES ya incrustada, nada que estampe (lo invalidaría);
 * - con proceso de firma avanzada abierto, nada que toque el PDF: el servicio ya tiene su copia y al cerrar devuelve
 *   la suya, así que una autógrafa o un PAdES posteriores se perderían.
 */
export function allowedMethodsForRequest(request: RequestLike): SignatureMethod[] {
  if (request.multilateralProcessId) {
    return request.methods.filter((m) => !VISUAL_STAMP_METHODS.includes(m) && !PADES_METHODS.includes(m));
  }
  if (!requestHasPadesSignature(request)) return [...request.methods];
  return request.methods.filter((m) => !VISUAL_STAMP_METHODS.includes(m));
}

/**
 * Advertencia al crear: en orden SECUENCIAL, si se autoriza DIGITAL y algún
 * método visual, los firmantes posteriores a una firma DIGITAL ya no podrán
 * usar los visuales.
 */
export function creationWarnings(order: string, methods: SignatureMethod[]): string[] {
  const hasVisual = methods.some((m) => VISUAL_STAMP_METHODS.includes(m));
  const warnings: string[] = [];
  if (order === 'SECUENCIAL' && hasVisual && methods.some((m) => PADES_METHODS.includes(m))) warnings.push(VISUAL_AFTER_DIGITAL_ORDER);
  // Con firma avanzada, la autógrafa solo vale antes de que alguien abra el proceso remoto.
  if (hasVisual && methods.includes('MULTILATERAL')) warnings.push(VISUAL_BEFORE_MULTILATERAL);
  return warnings;
}
