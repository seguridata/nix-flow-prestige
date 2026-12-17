import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { parseJson, sendOutbound, type FetchLike, type OutboundResponse } from './outbound';

/**
 * Cliente de Verificamex Firma (antes DigitaFirma), "Flujo de firmado con biométricos"
 * (https://docs.verificamex.com/signature/api-docs-verificamex-firma.json).
 *
 * La API no tiene una verificación suelta: la identidad se valida para un FIRMANTE de un documento de su plataforma.
 * Por eso, por cada firmante:
 *   1. POST /v1/documents con un solo firmante, notificaciones apagadas, sin marca y solo firma VERIFICAMEX.
 *   2. POST /v1/documents/{uuid} con un PDF de constancia propio (referencia opaca + SHA-256 del documento). El
 *      documento real NUNCA se sube: el proveedor solo valida identidad; la firma la hace Prestige.
 *   3. POST /v1/signatures/{signatureId}/signature_flows → flujo con enlace alojado donde el firmante se valida.
 *   4. GET  /v1/signatures/{signatureId}/signature_flows/{flowId} → ON_HOLD | PROCESSING | COMPLETED | ERROR.
 *      Con ERROR hay hasta 3 intentos (POST …/retry).
 * Lo que documentan que regresa: lectura de la INE, lista nominal y RENAPO. NO documentan prueba de vida ni selfie.
 *
 * Autenticación: cabecera `X-Api-Key: id:secret`.
 *
 * Partes que la especificación no detalla (se confirman con la llave de pruebas): la forma exacta del JSON de
 * respuesta (se acepta `{data: …}`, arreglo u objeto) y el nombre del campo con el enlace alojado (se toma la primera
 * URL https del flujo que no sea la de la API). Si no aparece, se responde 502 `VERIFICAMEX_NO_LINK`; nunca se inventa.
 */

export type VerificamexFlowStatus = 'ON_HOLD' | 'PROCESSING' | 'COMPLETED' | 'ERROR';

export interface VerificamexFlow {
  flowId: string;
  status: VerificamexFlowStatus | null;
  tries: number | null;
  errorMessage: string | null;
  /** Enlace alojado para el firmante, si viene. */
  url: string | null;
  /** Lectura de INE, lista nominal y RENAPO (si ya hay). Va cifrada a la evidencia. */
  details: unknown;
  raw: unknown;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Primer objeto útil de una respuesta: `{data: x}`, `[x]` o `x`. */
export function unwrapOne(json: unknown): Obj | null {
  let v: unknown = json;
  if (isObj(v) && 'data' in v) v = v.data;
  if (Array.isArray(v)) v = v[0];
  return isObj(v) ? v : null;
}

/** Ids de los firmantes de un documento recién creado (relaciones `signatures`, con o sin `data`). */
export function signatureIdsOf(doc: Obj): string[] {
  const rel = isObj(doc.relationships) ? doc.relationships : {};
  const nested = isObj(doc.document) ? doc.document : {};
  const candidates: unknown[] = [rel.signatures, nested.signatures, doc.signatures];
  for (const c of candidates) {
    const list = isObj(c) && Array.isArray(c.data) ? c.data : Array.isArray(c) ? c : null;
    if (!list) continue;
    const ids = list.map((s) => (isObj(s) ? (typeof s.id === 'string' ? s.id : typeof s.signatureId === 'string' ? s.signatureId : null) : null));
    const ok = ids.filter((x): x is string => Boolean(x));
    if (ok.length) return ok;
  }
  return [];
}

function collectUrls(v: unknown, out: string[], depth = 0) {
  if (depth > 4 || v === null || v === undefined) return;
  if (typeof v === 'string') {
    if (/^https:\/\//i.test(v)) out.push(v);
    return;
  }
  if (Array.isArray(v)) return v.forEach((x) => collectUrls(x, out, depth + 1));
  if (isObj(v)) for (const [k, x] of Object.entries(v)) if (k !== 'self') collectUrls(x, out, depth + 1);
}

/** Interpreta un flujo de firmado. `apiHost` se excluye al buscar el enlace alojado. */
export function flowFrom(json: unknown, apiHost: string): VerificamexFlow | null {
  const f = unwrapOne(json);
  if (!f) return null;
  const attrs = isObj(f.attributes) ? f.attributes : {};
  const inner = isObj(f.signatureFlow) ? f.signatureFlow : isObj(attrs.signatureFlow) ? attrs.signatureFlow : {};
  const pick = (k: string): unknown => attrs[k] ?? inner[k] ?? f[k];
  const id = (typeof f.id === 'string' && f.id) || (typeof inner.id === 'string' && inner.id) || null;
  if (!id) return null;
  const statusRaw = pick('status');
  const status = ['ON_HOLD', 'PROCESSING', 'COMPLETED', 'ERROR'].includes(String(statusRaw)) ? (statusRaw as VerificamexFlowStatus) : null;
  const tryRaw = pick('try');
  const urls: string[] = [];
  collectUrls(f.links, urls);
  collectUrls(pick('providerData'), urls);
  const url = urls.find((u) => {
    try {
      return new URL(u).host.toLowerCase() !== apiHost.toLowerCase();
    } catch {
      return false;
    }
  });
  return {
    flowId: id,
    status,
    tries: typeof tryRaw === 'number' ? tryRaw : null,
    errorMessage: typeof pick('errorMessage') === 'string' ? (pick('errorMessage') as string) : null,
    url: url ?? null,
    details: attrs.verificamexResponse ?? attrs.verificationDetails ?? f.verificamexResponse ?? null,
    raw: f,
  };
}

@Injectable()
export class VerificamexClient {
  fetchImpl: FetchLike = fetch;

  private get apiKey() {
    return process.env.VERIFICAMEX_API_KEY?.trim() ?? '';
  }
  private get baseUrl() {
    return (process.env.VERIFICAMEX_API_URL?.trim() ?? '').replace(/\/$/, '');
  }
  private get companyId() {
    return process.env.VERIFICAMEX_COMPANY_ID?.trim() ?? '';
  }
  private get aliasDomain() {
    return process.env.IDV_ALIAS_EMAIL_DOMAIN?.trim().toLowerCase() ?? '';
  }

  get problem(): string | null {
    const missing = [
      !this.apiKey && 'VERIFICAMEX_API_KEY',
      !this.baseUrl && 'VERIFICAMEX_API_URL',
      !this.companyId && 'VERIFICAMEX_COMPANY_ID',
      !this.aliasDomain && 'IDV_ALIAS_EMAIL_DOMAIN',
    ].filter(Boolean);
    if (missing.length) return `faltan ${missing.join(', ')}`;
    if (!/^https:\/\//i.test(this.baseUrl)) return 'VERIFICAMEX_API_URL debe ser https';
    if (!this.apiKey.includes(':')) return 'VERIFICAMEX_API_KEY debe tener la forma id:secret';
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(this.aliasDomain)) return 'IDV_ALIAS_EMAIL_DOMAIN no es un dominio válido';
    return null;
  }

  get configured(): boolean {
    return this.problem === null;
  }

  private require() {
    const p = this.problem;
    if (p) throw new ServiceUnavailableException(`Verificamex no está configurado: ${p}`);
  }

  private get apiHost() {
    return new URL(this.baseUrl).host;
  }

  private check(res: OutboundResponse, what: string) {
    if (res.status < 200 || res.status >= 300) {
      throw new BadGatewayException(`Verificamex ${what} respondió ${res.status}`);
    }
  }

  private send(method: 'GET' | 'POST', path: string, body?: { json?: unknown; multipart?: { bytes: Uint8Array; contentType: string } }) {
    const headers: Record<string, string> = { 'x-api-key': this.apiKey };
    let payload: string | Uint8Array | undefined;
    if (body?.json !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body.json);
    } else if (body?.multipart) {
      headers['content-type'] = body.multipart.contentType;
      payload = body.multipart.bytes;
    }
    return sendOutbound({ provider: 'verificamex', url: `${this.baseUrl}${path}`, method, headers, body: payload, timeoutMs: 30_000 }, this.fetchImpl);
  }

  /**
   * Correo que se registra para el firmante: un alias opaco en el dominio neutro (`IDV_ALIAS_EMAIL_DOMAIN`). Con las
   * notificaciones apagadas el proveedor no escribe a esa dirección; así el correo real (y su dominio) no sale.
   */
  aliasEmail(ref: string): string {
    const local = createHmac('sha256', this.apiKey).update(ref).digest('hex').slice(0, 24);
    return `v-${local}@${this.aliasDomain}`;
  }

  /** Pasos 1 y 2: documento de un firmante con la constancia propia. Devuelve el documento y el id del firmante. */
  async createSignerDocument(p: { ref: string; name: string; curp?: string | null; pdf: Buffer; filename: string }) {
    this.require();
    const created = await this.send('POST', '/v1/documents', {
      json: {
        tries: 1,
        remember_every: 1,
        remember_at: '09:00',
        sign_mode: 'CLASSIC',
        sign_position: 'NONE',
        mode_logo: 'NO_BRANDING',
        notification_mode: 'DISABLED',
        company_id: this.companyId,
        sign_ordered: 'INACTIVE',
        config: { allow_type_signatures: ['VERIFICAMEX'] },
        signatures: [{ name: p.name, email: this.aliasEmail(p.ref), ...(p.curp ? { rfc: p.curp } : {}) }],
        spectators: [],
      },
    });
    this.check(created, 'POST /v1/documents');
    const doc = unwrapOne(parseJson<unknown>(created, 'Verificamex POST /v1/documents'));
    const documentId = doc && typeof doc.id === 'string' ? doc.id : null;
    if (!doc || !documentId) throw new BadGatewayException('Verificamex no devolvió el id del documento');

    const form = new FormData();
    form.append('document', new Blob([new Uint8Array(p.pdf)], { type: 'application/pdf' }), p.filename);
    const encoded = new Response(form);
    const multipart = { bytes: new Uint8Array(await encoded.arrayBuffer()), contentType: encoded.headers.get('content-type') ?? 'multipart/form-data' };
    const uploaded = await this.send('POST', `/v1/documents/${encodeURIComponent(documentId)}`, { multipart });
    this.check(uploaded, 'POST /v1/documents/{uuid}');
    const after = unwrapOne(parseJson<unknown>(uploaded, 'Verificamex POST /v1/documents/{uuid}'));
    const ids = signatureIdsOf(doc).length ? signatureIdsOf(doc) : after ? signatureIdsOf(after) : [];
    if (ids.length !== 1) throw new BadGatewayException('Verificamex no devolvió el id del firmante');
    return { documentId, signatureId: ids[0] };
  }

  /** Paso 3: crea el flujo biométrico. Exige el enlace alojado. */
  async createFlow(signatureId: string): Promise<VerificamexFlow & { url: string }> {
    this.require();
    const res = await this.send('POST', `/v1/signatures/${encodeURIComponent(signatureId)}/signature_flows`);
    this.check(res, 'POST /signature_flows');
    return this.withLink(flowFrom(parseJson<unknown>(res, 'Verificamex POST /signature_flows'), this.apiHost));
  }

  async getFlow(signatureId: string, flowId: string): Promise<VerificamexFlow> {
    this.require();
    const res = await this.send('GET', `/v1/signatures/${encodeURIComponent(signatureId)}/signature_flows/${encodeURIComponent(flowId)}`);
    this.check(res, 'GET /signature_flows/{id}');
    const flow = flowFrom(parseJson<unknown>(res, 'Verificamex GET /signature_flows/{id}'), this.apiHost);
    if (!flow) throw new BadGatewayException('Verificamex devolvió un flujo sin id');
    return flow;
  }

  /** Otro intento tras ERROR (el proveedor admite hasta 3). */
  async retry(signatureId: string, flowId: string): Promise<VerificamexFlow & { url: string }> {
    this.require();
    const res = await this.send('POST', `/v1/signatures/${encodeURIComponent(signatureId)}/signature_flows/${encodeURIComponent(flowId)}/retry`);
    this.check(res, 'POST /signature_flows/{id}/retry');
    return this.withLink(flowFrom(parseJson<unknown>(res, 'Verificamex POST /retry'), this.apiHost));
  }

  private withLink(flow: VerificamexFlow | null): VerificamexFlow & { url: string } {
    if (!flow) throw new BadGatewayException('Verificamex devolvió un flujo sin id');
    if (!flow.url) {
      throw new BadGatewayException({ error: 'VERIFICAMEX_NO_LINK', message: 'Verificamex creó el flujo pero no devolvió el enlace para el firmante' });
    }
    return { ...flow, url: flow.url };
  }
}
