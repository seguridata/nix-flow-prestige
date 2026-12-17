import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { parseJson, sendOutbound, type FetchLike, type OutboundResponse } from './outbound';

/**
 * Cliente de la API pública v1 de Veriff (https://devdocs.veriff.com/apidocs) para la PRUEBA DE VIDA únicamente
 * (solución Biometric Liveness, integración propia en Veriff). No se usa su verificación de documento.
 *
 * Dos modos (`VERIFF_MODE`):
 *  - `api` (por defecto): la cámara la abre nuestra pantalla y el BFF sube las fotos de la cara. El navegador del
 *    firmante nunca habla con Veriff, así que Veriff no ve el Origin ni el Referer de nuestra app.
 *    POST /sessions → POST /sessions/{id}/media (`face`, varias tomas) → PATCH `submitted` → decisión.
 *  - `hosted`: se abre el flujo web de Veriff (`verification.url`) en pestaña nueva y sin Referer; al terminar Veriff
 *    regresa a `IDV_RETURN_URL`, una página del relay en el dominio neutro. Sirve para las soluciones que Veriff solo
 *    ofrece por su propio flujo (p. ej. Presence Verification).
 * La decisión llega por webhook firmado con HMAC (vía relay) o se consulta con GET /sessions/{id}/decision.
 *
 * Autenticación: `X-AUTH-CLIENT` = API key; `X-HMAC-SIGNATURE` = HMAC-SHA256 hex con la llave secreta compartida del
 * cuerpo (POST/PATCH) o del id de sesión (GET/DELETE). POST /sessions no lleva firma.
 */

export type VeriffMediaContext = 'face';

export interface VeriffDecision {
  sessionId: string;
  /** approved | declined | resubmission_requested | expired | abandoned | review | submitted | started | created … */
  status: string | null;
  code: number | null;
  reason: string | null;
  decisionTime: string | null;
  /** La verificación completa tal cual llegó (persona, documento, revisiones). Va cifrada a la evidencia. */
  raw: unknown;
}

export function veriffHmac(payload: string | Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/** Compara firmas hex en tiempo constante. */
export function hmacMatches(expectedHex: string, receivedHex: string | undefined | null): boolean {
  if (!receivedHex) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(receivedHex.trim().toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Extrae la decisión de un cuerpo de webhook de decisión o de GET /decision (misma forma: `{ status, verification }`). */
export function decisionFromPayload(body: unknown): VeriffDecision | null {
  if (typeof body !== 'object' || body === null) return null;
  const v = (body as { verification?: Record<string, unknown> }).verification;
  if (!v || typeof v !== 'object' || typeof v.id !== 'string') return null;
  return {
    sessionId: v.id,
    status: typeof v.status === 'string' ? v.status : null,
    code: typeof v.code === 'number' ? v.code : null,
    reason: typeof v.reason === 'string' ? v.reason : null,
    decisionTime: typeof v.decisionTime === 'string' ? v.decisionTime : null,
    raw: v,
  };
}

@Injectable()
export class VeriffClient {
  /** Inyectable en pruebas. */
  fetchImpl: FetchLike = fetch;

  private get apiKey() {
    return process.env.VERIFF_API_KEY?.trim() ?? '';
  }
  private get secret() {
    return process.env.VERIFF_SHARED_SECRET?.trim() ?? '';
  }
  private get baseUrl() {
    return (process.env.VERIFF_BASE_URL?.trim() ?? '').replace(/\/$/, '');
  }

  /** Por qué no está disponible, o `null` si lo está. Sin las tres variables el proveedor queda apagado. */
  get mode(): 'api' | 'hosted' {
    return process.env.VERIFF_MODE?.trim().toLowerCase() === 'hosted' ? 'hosted' : 'api';
  }

  private get returnUrl() {
    return process.env.IDV_RETURN_URL?.trim() ?? '';
  }

  get problem(): string | null {
    const missing = [
      !this.apiKey && 'VERIFF_API_KEY',
      !this.secret && 'VERIFF_SHARED_SECRET',
      !this.baseUrl && 'VERIFF_BASE_URL',
      this.mode === 'hosted' && !this.returnUrl && 'IDV_RETURN_URL',
    ].filter(Boolean);
    if (missing.length) return `faltan ${missing.join(', ')}`;
    if (!/^https:\/\//i.test(this.baseUrl)) return 'VERIFF_BASE_URL debe ser https';
    if (this.mode === 'hosted' && !/^https:\/\//i.test(this.returnUrl)) return 'IDV_RETURN_URL debe ser https';
    return null;
  }

  get configured(): boolean {
    return this.problem === null;
  }

  private require() {
    const p = this.problem;
    if (p) throw new ServiceUnavailableException(`Veriff no está configurado: ${p}`);
  }

  private url(path: string) {
    return `${this.baseUrl}/v1${path}`;
  }

  private check(res: OutboundResponse, what: string) {
    if (res.status < 200 || res.status >= 300) {
      let detail = '';
      try {
        const j = JSON.parse(res.raw.toString('utf8')) as { message?: string; code?: number };
        detail = [j.code, j.message].filter(Boolean).join(' ');
      } catch {
        /* sin detalle */
      }
      throw new BadGatewayException(`Veriff ${what} respondió ${res.status}${detail ? `: ${detail}` : ''}`);
    }
  }

  /** Si Veriff firma la respuesta, la firma debe cuadrar (evita aceptar una decisión alterada en el camino). */
  private assertSignedResponse(res: OutboundResponse) {
    const sig = res.headers.get('x-hmac-signature') ?? res.headers.get('vrf-hmac-signature');
    if (sig && !hmacMatches(veriffHmac(res.raw, this.secret), sig)) {
      throw new BadGatewayException('La firma HMAC de la respuesta de Veriff no coincide');
    }
  }

  /**
   * Crea la sesión. `vendorData` y `endUserId` son referencias opacas nuestras (ni correo, ni nombre, ni id interno).
   * Solo en modo `hosted` se manda `callback`, y es la página neutra del relay.
   */
  async createSession(p: { vendorData: string; endUserId: string }) {
    this.require();
    const verification: Record<string, unknown> = { vendorData: p.vendorData, endUserId: p.endUserId };
    if (this.mode === 'hosted') verification.callback = this.returnUrl;
    const body = JSON.stringify({ verification });
    const res = await sendOutbound(
      { provider: 'veriff', url: this.url('/sessions'), method: 'POST', body, headers: { 'content-type': 'application/json', 'x-auth-client': this.apiKey } },
      this.fetchImpl,
    );
    this.check(res, 'POST /sessions');
    const json = parseJson<{ status?: string; verification?: { id?: string; url?: string } }>(res, 'Veriff POST /sessions');
    const id = json.verification?.id;
    if (!id) throw new BadGatewayException('Veriff no devolvió el id de la sesión');
    const url = this.mode === 'hosted' ? json.verification?.url ?? null : null;
    if (this.mode === 'hosted' && !url) throw new BadGatewayException('Veriff no devolvió la URL del flujo');
    return { sessionId: id, url };
  }

  /** Sube una imagen (data URI base64). Veriff recomienda varias fotos de `face` para la prueba de vida. */
  async uploadMedia(sessionId: string, context: VeriffMediaContext, bytes: Buffer, mime: string) {
    this.require();
    const body = JSON.stringify({
      image: { context, content: `data:${mime};base64,${bytes.toString('base64')}` },
    });
    const res = await sendOutbound(
      {
        provider: 'veriff',
        url: this.url(`/sessions/${encodeURIComponent(sessionId)}/media`),
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', 'x-auth-client': this.apiKey, 'x-hmac-signature': veriffHmac(body, this.secret) },
        timeoutMs: 60_000,
      },
      this.fetchImpl,
    );
    this.check(res, `POST /sessions/{id}/media (${context})`);
  }

  /** Pasa la sesión a revisión. Después ya no se admite subir fotos. */
  async submit(sessionId: string) {
    this.require();
    const body = JSON.stringify({ verification: { status: 'submitted' } });
    const res = await sendOutbound(
      {
        provider: 'veriff',
        url: this.url(`/sessions/${encodeURIComponent(sessionId)}`),
        method: 'PATCH',
        body,
        headers: { 'content-type': 'application/json', 'x-auth-client': this.apiKey, 'x-hmac-signature': veriffHmac(body, this.secret) },
      },
      this.fetchImpl,
    );
    this.check(res, 'PATCH /sessions/{id}');
  }

  /** Decisión vigente. `null` si Veriff aún no decide (sin `verification` en la respuesta). */
  async decision(sessionId: string): Promise<VeriffDecision | null> {
    this.require();
    const res = await sendOutbound(
      {
        provider: 'veriff',
        url: this.url(`/sessions/${encodeURIComponent(sessionId)}/decision`),
        method: 'GET',
        headers: { 'x-auth-client': this.apiKey, 'x-hmac-signature': veriffHmac(sessionId, this.secret) },
      },
      this.fetchImpl,
    );
    this.check(res, 'GET /sessions/{id}/decision');
    this.assertSignedResponse(res);
    return decisionFromPayload(parseJson<unknown>(res, 'Veriff GET /decision'));
  }

  /**
   * Webhook de decisión: `x-auth-client` debe ser nuestra API key y `x-hmac-signature` el HMAC del cuerpo CRUDO.
   * Devuelve la decisión o `null` si la firma no cuadra.
   */
  verifyWebhook(raw: Buffer, headers: { authClient?: string; signature?: string }): VeriffDecision | null {
    if (!this.configured) return null;
    if (!headers.authClient || headers.authClient.trim() !== this.apiKey) return null;
    if (!hmacMatches(veriffHmac(raw, this.secret), headers.signature)) return null;
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return null;
    }
    return decisionFromPayload(body);
  }
}
