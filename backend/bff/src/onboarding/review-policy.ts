import { ForbiddenException } from '@nestjs/common';
import type { OnboardingStatus } from '@prisma/client';

/** Lo que la mesa de control puede pedir que se corrija. */
export const CORRECTION_ITEMS = ['INE_FRENTE', 'INE_REVERSO', 'SELFIE', 'DATOS'] as const;
export type CorrectionItem = (typeof CORRECTION_ITEMS)[number];

/** Un motivo más corto no explica nada a quien pidió el alta ni a una auditoría. */
export const MIN_REASON = 10;

/** Un alta habilitada o rechazada ya no admite capturas, cambios de datos ni otra decisión. */
export const isClosed = (status: OnboardingStatus) => status === 'HABILITADO' || status === 'RECHAZADO';

interface CaseEvidence {
  ineFront: unknown;
  ineBack: unknown;
  selfie: unknown;
  correctionItems?: string[] | null;
}

export const hasAllEvidence = (c: CaseEvidence) => Boolean(c.ineFront && c.ineBack && c.selfie);

/** Estado de un alta abierta según sus pruebas. Nunca devuelve una decisión: esa solo la toma una persona. */
export function openStatus(c: CaseEvidence): OnboardingStatus {
  if (c.correctionItems?.length) return 'CORRECCION';
  if (hasAllEvidence(c)) return 'EN_REVISION';
  if (c.ineFront && c.ineBack) return 'INE';
  return c.selfie ? 'PRUEBA_VIDA' : 'DATOS';
}

export type ReviewBlock = 'REQUESTER' | 'SELF';

const same = (a: string | null | undefined, b: string) => Boolean(a) && a!.toLowerCase() === b.toLowerCase();

/** Por qué esta persona no puede decidir sobre el alta; null si sí puede. */
export function reviewBlock(c: { requestedBy: string; username?: string | null }, actorId: string): ReviewBlock | null {
  if (same(c.requestedBy, actorId)) return 'REQUESTER';
  return same(c.username, actorId) ? 'SELF' : null;
}

/** Quien pidió el alta, o la propia persona, no decide sobre ella. */
export function assertCanReview(c: { requestedBy: string; username?: string | null }, actorId: string): void {
  const block = reviewBlock(c, actorId);
  if (!block) return;
  throw new ForbiddenException({
    error: 'REVIEWER_NOT_ALLOWED',
    message:
      block === 'REQUESTER'
        ? 'Tú pediste esta alta: la debe revisar otra persona de RH o administración.'
        : 'Es tu propia alta: la debe revisar otra persona de RH o administración.',
  });
}
