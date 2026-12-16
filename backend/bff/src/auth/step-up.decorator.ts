import { applyDecorators, ForbiddenException, SetMetadata } from '@nestjs/common';

export const STEP_UP_KEY = 'stepUpMaxAgeSeconds';
export const STEP_UP_DEFERRED_KEY = 'stepUpDeferred';

/**
 * A-11 — exige autenticación reciente para acciones sensibles. Si el `auth_time`
 * del token es más antiguo que `maxAgeSeconds`, `StepUpGuard` responde 403
 * `{ error: 'step_up_required', ... }` y el frontend fuerza un re-login
 * (`max_age` de OIDC).
 *
 * Con `{ deferred: true }` la guarda no corta la petición: deja el resultado en
 * `req.stepUp` y la ruta decide (p. ej. la firma dentro de una sesión de firma
 * ya abierta con autenticación reciente no vuelve a pedir contraseña a la mitad).
 */
export const StepUp = (maxAgeSeconds = 300, opts: { deferred?: boolean } = {}) =>
  opts.deferred
    ? applyDecorators(SetMetadata(STEP_UP_KEY, maxAgeSeconds), SetMetadata(STEP_UP_DEFERRED_KEY, true))
    : SetMetadata(STEP_UP_KEY, maxAgeSeconds);

/** Resultado de la guarda en rutas `deferred`: `stale` = la autenticación es más vieja que el máximo. */
export interface StepUpState {
  stale: boolean;
  maxAgeSeconds: number;
  authAgeSeconds: number | null;
}

export function stepUpRequired(state: Pick<StepUpState, 'maxAgeSeconds' | 'authAgeSeconds'>): ForbiddenException {
  return new ForbiddenException({
    error: 'step_up_required',
    message: 'Esta acción requiere volver a autenticarte',
    maxAgeSeconds: state.maxAgeSeconds,
    authAgeSeconds: state.authAgeSeconds,
  });
}

/**
 * Firma y `multilateral/begin`: con `signingSessionId` la autenticación reciente ya se exigió al ABRIR la sesión
 * (`POST /signing-sessions`), y el servicio comprueba que la sesión siga viva, sea del firmante y cubra el documento.
 * Sin sesión, la regla de siempre: autenticación de los últimos `maxAgeSeconds`.
 */
export function assertStepUpOrSigningSession(state: StepUpState | undefined, signingSessionId: string | undefined) {
  if (state?.stale && !signingSessionId) throw stepUpRequired(state);
}
