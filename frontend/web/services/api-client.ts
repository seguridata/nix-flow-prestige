// Todas las llamadas pasan por el proxy de route handlers (/api/bff/*), que
// adjunta el Bearer token de la sesión server-side. El navegador nunca ve el token.
const BASE_URL = "/api/bff";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  idempotencyKey?: string;
  /** `blob`: respuesta binaria (imágenes). Por defecto, JSON. */
  as?: "json" | "blob";
}

/** `session_unavailable` lo responde el proxy ANTES de tocar el BFF, así que reintentar es seguro (aun en POST). */
const SESSION_RETRY_DELAYS_MS = [1_000, 3_000];

async function request<T>(path: string, options: RequestOptions = {}, attempt = 0): Promise<T> {
  const { body, idempotencyKey, headers, as = "json", ...rest } = options;
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  // Blob: bytes crudos (las partes de una subida grande).
  const isBlob = !isForm && typeof Blob !== "undefined" && body instanceof Blob;

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      ...rest,
      headers: {
        // FormData: el navegador pone el content-type con el boundary correcto.
        ...(isForm ? {} : { "content-type": isBlob ? "application/octet-stream" : "application/json" }),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        ...headers,
      },
      body: isForm || isBlob ? (body as FormData | Blob) : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    const hint =
      error instanceof Error && /fetch|network|failed/i.test(error.message)
        ? `No hay conexión con el BFF en ${BASE_URL}${path}. Arranca el backend (bun run dev en la raíz, o nest start en backend/bff) y Postgres.`
        : error instanceof Error
          ? error.message
          : "Error de red";
    throw new ApiError(hint, 0, error);
  }

  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined") {
      // Con la búsqueda incluida (`?ids=...` del lote), para volver al mismo punto tras iniciar sesión.
      window.location.href = `/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    }
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }
    // Keycloak no respondió al renovar el token: la sesión sigue viva, se reintenta sin mandar al login.
    if (
      res.status === 503 &&
      (parsed as { error?: string })?.error === "session_unavailable" &&
      attempt < SESSION_RETRY_DELAYS_MS.length
    ) {
      await new Promise((r) => setTimeout(r, SESSION_RETRY_DELAYS_MS[attempt]));
      return request<T>(path, options, attempt + 1);
    }
    // A-11 — step-up: reautenticar con `max_age` y volver a la misma pantalla.
    if (
      res.status === 403 &&
      typeof window !== "undefined" &&
      (parsed as { error?: string })?.error === "step_up_required"
    ) {
      const maxAge = (parsed as { maxAgeSeconds?: number }).maxAgeSeconds ?? 300;
      const returnTo = window.location.pathname + window.location.search;
      window.location.href = `/api/auth/login?maxAge=${maxAge}&returnTo=${encodeURIComponent(returnTo)}`;
    }
    const detail = (parsed as { errors?: unknown })?.errors;
    const detailText = Array.isArray(detail) && detail.every((d) => typeof d === "string") ? ` ${detail.join(" ")}` : "";
    const message = (parsed as { message?: unknown })?.message;
    throw new ApiError(
      `${typeof message === "string" && message ? message : fallbackMessage(res.status, path)}${detailText}`,
      res.status,
      parsed,
    );
  }

  if (res.status === 204) return undefined as T;
  return (as === "blob" ? await res.blob() : await res.json()) as T;
}

/**
 * Mensaje cuando la respuesta no trae uno propio. El 413 suele venir del proxy web (Vercel, 4.5 MB por petición) y no
 * del BFF, así que llega sin cuerpo JSON.
 */
export function fallbackMessage(status: number, path: string): string {
  if (status === 413) return "El archivo es demasiado grande para subirlo.";
  return `Error ${status} en ${path}`;
}

export const apiClient = {
  get: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: "GET" }),
  blob: (path: string) => request<Blob>(path, { method: "GET", as: "blob" }),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: "POST", body }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: "PUT", body }),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: "PATCH", body }),
  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: "DELETE" }),
};

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
