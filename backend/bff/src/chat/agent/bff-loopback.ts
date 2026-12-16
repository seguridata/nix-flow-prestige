import { Injectable } from '@nestjs/common';

/**
 * Credenciales de la petición original del usuario. Se reenvían tal cual al propio BFF para que cada consulta o acción
 * del agente pase por los MISMOS guards que la web: JWT, `TenantContextGuard`, roles, RLS, cuotas y validación de DTO.
 * Nunca se guardan, nunca se registran y nunca llegan al modelo.
 */
export interface CallerCredentials {
  authorization: string;
  tenant?: string;
  correlationId?: string;
}

export interface LoopbackResult {
  ok: boolean;
  status: number;
  body: unknown;
}

const TIMEOUT_MS = 15_000;

/** Base del propio BFF. `CHAT_LOOPBACK_URL` permite apuntar a otro puerto o a otro host interno (p. ej. detrás de un sidecar). */
export function loopbackBase(): string {
  const explicit = process.env.CHAT_LOOPBACK_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const port = Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 3000;
  return `http://127.0.0.1:${port}`;
}

/**
 * Cliente HTTP hacia el propio BFF con la identidad del usuario. Es deliberadamente "tonto": no conoce roles, tenants ni
 * reglas; si la web no puede hacer algo con ese token, el agente tampoco.
 */
@Injectable()
export class BffLoopback {
  async request(method: 'GET' | 'POST', path: string, creds: CallerCredentials, body?: unknown): Promise<LoopbackResult> {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('..')) throw new Error('Ruta interna inválida');
    const headers: Record<string, string> = { authorization: creds.authorization, accept: 'application/json' };
    if (creds.tenant) headers['x-tenant-id'] = creds.tenant;
    if (creds.correlationId) headers['x-correlation-id'] = creds.correlationId;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(`${loopbackBase()}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      return { ok: false, status: 0, body: { message: 'No se pudo consultar Prestige en este momento.' } };
    }
    const text = await res.text().catch(() => '');
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* respuesta no JSON: se deja como texto */
    }
    return { ok: res.ok, status: res.status, body: parsed };
  }

  get(path: string, creds: CallerCredentials) {
    return this.request('GET', path, creds);
  }

  /**
   * Únicas rutas POST que una herramienta puede usar: cálculos sin efectos que la web también llama antes de enviar.
   * Cualquier otra ruta POST se rechaza aquí, antes de salir.
   */
  previewPost(path: string, creds: CallerCredentials, body: unknown) {
    if (!/^\/document-templates\/[A-Za-z0-9_-]{1,100}\/preview-flow$/.test(path)) throw new Error('Ruta POST no permitida para el agente');
    return this.request('POST', path, creds, body);
  }
}
