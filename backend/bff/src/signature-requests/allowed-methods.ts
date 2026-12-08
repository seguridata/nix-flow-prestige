import { BadRequestException } from '@nestjs/common';
import type { SignatureMethod } from '@prisma/client';

/**
 * MULTILATERAL es todo o nada: el PDF final lo entrega el servicio remoto con las firmas
 * de todos, así que no se puede mezclar con métodos que reescriben o encadenan el PDF.
 * Se exige en el servidor para que valga también por API, webhooks y SDK.
 */
export function assertMultilateralExclusive(methods: readonly SignatureMethod[]): void {
  if (methods.includes('MULTILATERAL') && methods.some((m) => m !== 'MULTILATERAL')) {
    throw new BadRequestException({
      error: 'MULTILATERAL_EXCLUSIVE',
      message: 'La firma multilateral no se puede combinar con otros métodos de firma en la misma solicitud',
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

/** Métodos que dejan una firma PAdES en el PDF: la CA interna (DIGITAL) y el certificado de un solo uso. */
export const PADES_METHODS: readonly SignatureMethod[] = ['DIGITAL', 'CERTIFICADO_UNICO'];

interface RequestLike {
  methods: SignatureMethod[];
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

/** Métodos que el siguiente firmante puede usar HOY sobre el estado actual del PDF. */
export function allowedMethodsForRequest(request: RequestLike): SignatureMethod[] {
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
  return order === 'SECUENCIAL' && hasVisual && methods.some((m) => PADES_METHODS.includes(m))
    ? [VISUAL_AFTER_DIGITAL_ORDER]
    : [];
}
