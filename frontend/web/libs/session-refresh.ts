/**
 * Renovación del access token sin sacar al usuario por accidente.
 *
 * Antes, cualquier fallo al renovar (Keycloak lento, un corte de red o dos peticiones renovando a la vez el mismo
 * refresh token) borraba la sesión y mandaba al login a la mitad de una firma. Aquí se separan los dos casos:
 *  - `rejected`: Keycloak dice que el refresh token ya no vale (`invalid_grant`: sesión vencida, cerrada o
 *    revocada). Solo entonces se cierra la sesión.
 *  - `unavailable`: error de red o 5xx. La sesión se conserva y la petición responde 503 para reintentar.
 * Además, las renovaciones simultáneas de una misma sesión se juntan en una sola (single-flight).
 */

export class TokenEndpointError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
  ) {
    super(`Keycloak token endpoint ${status}`);
    this.name = "TokenEndpointError";
  }
}

/** La sesión de Keycloak ya no existe o el refresh token fue revocado: hay que volver a iniciar sesión. */
export class RefreshRejectedError extends Error {
  constructor(message = "La sesión ya no es válida") {
    super(message);
    this.name = "RefreshRejectedError";
  }
}

/** No se pudo renovar por un problema pasajero: la sesión sigue viva, la petición se puede reintentar. */
export class SessionUnavailableError extends Error {
  constructor(message = "No se pudo renovar la sesión en este momento") {
    super(message);
    this.name = "SessionUnavailableError";
  }
}

export function classifyRefreshFailure(error: unknown): RefreshRejectedError | SessionUnavailableError {
  // 400 invalid_grant (sesión vencida o revocada) y 401 (cliente inválido) no se arreglan reintentando.
  if (error instanceof TokenEndpointError) {
    if (error.status === 401) return new RefreshRejectedError();
    if (error.status === 400 && /invalid_grant/i.test(error.body)) return new RefreshRejectedError();
  }
  return new SessionUnavailableError();
}

const inflight = new Map<string, Promise<unknown>>();

/** Si ya hay una renovación en curso para `key`, devuelve esa misma promesa en vez de lanzar otra. */
export function singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const current = inflight.get(key) as Promise<T> | undefined;
  if (current) return current;
  const p = run().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Cada cuánto el navegador avisa que el usuario sigue activo (mantiene viva la sesión de Keycloak). */
export const KEEPALIVE_INTERVAL_MS = 4 * 60_000;

/** Solo se mantiene viva la sesión si hubo actividad real (tecla, clic, toque, trazo) en este lapso. */
export const ACTIVITY_WINDOW_MS = 5 * 60_000;

export function shouldKeepAlive(now: number, lastActivityAt: number, visible: boolean): boolean {
  return visible && now - lastActivityAt <= ACTIVITY_WINDOW_MS;
}
