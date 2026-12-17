import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Salida hacia los proveedores de verificación de identidad (Verificamex, Veriff) sin revelar el dominio propio.
 *
 * - Las llamadas salen del BFF (servidor a servidor): no llevan `Origin` ni `Referer`, y el `User-Agent` es genérico.
 * - Con `IDV_RELAY_URL` las llamadas pasan por el relay neutro (ver `deploy/idv-relay/`), alojado en un dominio que no
 *   es el de la empresa (uno propio aparte o un `*.vercel.app`). El proveedor ve la IP y el dominio del relay, no los
 *   del servidor. Sin relay se llama directo (el proveedor ve la IP del servidor, pero ningún dominio).
 * - Candado de salida: si la URL, una cabecera o el cuerpo contienen alguno de `IDV_FORBIDDEN_DOMAINS` (por defecto
 *   `seguridata`), la llamada NO se hace y se responde 503. Así ni un correo, ni un nombre de archivo, ni una URL de
 *   regreso con el dominio prohibido llegan al proveedor por descuido.
 */

export type IdvProvider = 'veriff' | 'verificamex';

export interface OutboundRequest {
  provider: IdvProvider;
  /** URL absoluta del proveedor (`https://…`). */
  url: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  /** Cuerpo ya serializado (JSON exacto que se firma) o binario (multipart armado por quien llama). */
  body?: string | Uint8Array;
  timeoutMs?: number;
}

export interface OutboundResponse {
  status: number;
  headers: Headers;
  /** Cuerpo crudo: lo necesita la verificación HMAC de las respuestas de Veriff. */
  raw: Buffer;
}

const GENERIC_USER_AGENT = 'idv-client/1.0';

/** Lista de cadenas prohibidas (en minúsculas). Vacía solo si se fija explícitamente `IDV_FORBIDDEN_DOMAINS=-`. */
export function forbiddenDomains(): string[] {
  const raw = process.env.IDV_FORBIDDEN_DOMAINS ?? 'seguridata';
  if (raw.trim() === '-') return [];
  return raw
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

/** Devuelve la primera cadena prohibida que aparece en `text`, o `null`. */
export function findForbidden(text: string, list = forbiddenDomains()): string | null {
  const lower = text.toLowerCase();
  return list.find((d) => lower.includes(d)) ?? null;
}

function bodyText(body: OutboundRequest['body']): string {
  if (body === undefined) return '';
  return typeof body === 'string' ? body : Buffer.from(body).toString('latin1');
}

/** Lanza si algo de la petición menciona un dominio prohibido. No incluye el valor en el error (puede ser PII). */
export function assertNeutral(req: Pick<OutboundRequest, 'url' | 'headers' | 'body'>, list = forbiddenDomains()): void {
  const parts: Array<[string, string]> = [['url', req.url], ['cuerpo', bodyText(req.body)]];
  for (const [k, v] of Object.entries(req.headers ?? {})) parts.push([`cabecera ${k}`, `${k}: ${v}`]);
  for (const [where, text] of parts) {
    const hit = findForbidden(text, list);
    if (hit) {
      throw new ServiceUnavailableException({
        error: 'IDV_DOMAIN_LEAK',
        message: `La llamada al proveedor de identidad se bloqueó: ${where} contiene un dominio que no debe salir`,
      });
    }
  }
}

function relayConfig(): { url: string; token: string } | null {
  const url = process.env.IDV_RELAY_URL?.trim();
  if (!url) return null;
  const token = process.env.IDV_RELAY_TOKEN?.trim();
  if (!token || token.length < 32) {
    throw new ServiceUnavailableException('IDV_RELAY_URL está configurado pero falta IDV_RELAY_TOKEN (32+ caracteres)');
  }
  return { url: url.replace(/\/$/, ''), token };
}

/** Valida al arrancar que el relay no viva en un dominio prohibido. */
export function relayProblem(): string | null {
  const url = process.env.IDV_RELAY_URL?.trim();
  if (!url) return null;
  if (!/^https:\/\//i.test(url)) return 'IDV_RELAY_URL debe ser https';
  if (findForbidden(url)) return 'IDV_RELAY_URL está en un dominio prohibido (IDV_FORBIDDEN_DOMAINS)';
  const token = process.env.IDV_RELAY_TOKEN?.trim();
  if (!token || token.length < 32) return 'falta IDV_RELAY_TOKEN (32+ caracteres)';
  return null;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Hace la llamada. Con relay: `POST {IDV_RELAY_URL}/out/{provider}` con la petición original descrita en cabeceras
 * `x-relay-*`; el relay solo reenvía a los hosts de su lista y quita lo demás.
 */
export async function sendOutbound(req: OutboundRequest, fetchImpl: FetchLike = fetch): Promise<OutboundResponse> {
  assertNeutral(req);
  const target = new URL(req.url);
  if (target.protocol !== 'https:') throw new ServiceUnavailableException('El proveedor de identidad debe usarse por https');
  const headers: Record<string, string> = { 'user-agent': GENERIC_USER_AGENT, accept: 'application/json', ...(req.headers ?? {}) };
  const relay = relayConfig();
  const signal = AbortSignal.timeout(req.timeoutMs ?? 20_000);
  let res: Response;
  try {
    if (relay) {
      const relayHeaders: Record<string, string> = {
        authorization: `Bearer ${relay.token}`,
        'x-relay-url': target.toString(),
        'x-relay-method': req.method,
        'x-relay-headers': Buffer.from(JSON.stringify(headers), 'utf8').toString('base64'),
        'content-type': 'application/octet-stream',
      };
      res = await fetchImpl(`${relay.url}/out/${req.provider}`, {
        method: 'POST',
        headers: relayHeaders,
        body: req.body === undefined ? undefined : typeof req.body === 'string' ? new Uint8Array(Buffer.from(req.body, 'utf8')) : new Uint8Array(req.body),
        redirect: 'manual',
        signal,
      });
    } else {
      res = await fetchImpl(target.toString(), {
        method: req.method,
        headers,
        body: req.body === undefined || typeof req.body === 'string' ? req.body : new Uint8Array(req.body),
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        signal,
      });
    }
  } catch (e) {
    throw new ServiceUnavailableException(`El proveedor de identidad no respondió: ${(e as Error).message}`);
  }
  return { status: res.status, headers: res.headers, raw: Buffer.from(await res.arrayBuffer()) };
}

export function parseJson<T>(res: OutboundResponse, what: string): T {
  try {
    return JSON.parse(res.raw.toString('utf8')) as T;
  } catch {
    throw new ServiceUnavailableException(`${what}: respuesta no es JSON (HTTP ${res.status})`);
  }
}
