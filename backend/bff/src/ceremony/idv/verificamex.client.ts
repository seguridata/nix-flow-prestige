import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { parseJson, sendOutbound, type FetchLike, type OutboundResponse } from './outbound';

/**
 * Cliente de la API de identidad de Verificamex: «Validación completa de INE (V2)»
 * (https://identity.docs.verificamex.com/en/ine-validation/complete-validation-v2/).
 *
 *   POST {VERIFICAMEX_API_URL}/identity/v2/validations/basic
 *   Authorization: Bearer {VERIFICAMEX_API_KEY}
 *   { ine_front, ine_back, selfie } en base64 (data URL)
 *
 * Una sola llamada hace el OCR del frente y del reverso, la comparación facial contra la selfie, la Lista Nominal y
 * RENAPO, y responde con el veredicto (`data.status`), el detalle de cada revisión (`documentInformation`) y una URL
 * firmada del certificado PDF que caduca en 1 hora (se descarga en el momento).
 *
 * Las fotos las toma el firmante en NUESTRA pantalla y las envía el BFF: el navegador no habla con Verificamex y el
 * proveedor no ve el dominio de la empresa (relay neutro opcional, ver outbound.ts). Cada validación cuesta tokens de la
 * cuenta (16 sin selfie, 20 con selfie): no se reintenta sola.
 */

export interface IneValidationResult {
  /** Identificador de la validación en Verificamex (sirve para consultarla o pedir que borren sus datos). */
  uuid: string;
  /** Veredicto de Verificamex. */
  approved: boolean;
  message: string | null;
  /** Revisiones que no salieron «Ok» (nombre legible), para explicar un rechazo. */
  failed: string[];
  /** Certificado de verificación en PDF, si se pudo descargar. */
  certificate: Buffer | null;
  /** Respuesta completa (va cifrada a la evidencia). */
  raw: unknown;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Interpreta la respuesta 200 de la validación completa. */
export function parseIneValidation(json: unknown): Omit<IneValidationResult, 'certificate'> & { reportUrl: string | null } {
  const data = isObj(json) && isObj(json.data) ? json.data : null;
  if (!data) throw new BadGatewayException('Verificamex respondió sin `data`');
  const uuid = typeof data.uuid === 'string' && data.uuid ? data.uuid : null;
  if (!uuid) throw new BadGatewayException('Verificamex respondió sin el uuid de la validación');
  const info = isObj(data.documentInformation) ? data.documentInformation : {};
  const checks = Array.isArray(info.documentVerifications) ? info.documentVerifications : [];
  const failed = checks
    .filter((c): c is Obj => isObj(c) && typeof c.result === 'string' && c.result.toLowerCase() !== 'ok')
    .map((c) => String(c.name ?? c.key ?? 'revisión'));
  const report = typeof data.reporte === 'string' && /^https:\/\//i.test(data.reporte) ? data.reporte : null;
  // El certificado no se guarda dentro de la respuesta: se descarga aparte y se guarda junto.
  const { reporte: _omit, ...rest } = data;
  return {
    uuid,
    approved: data.status === true,
    message: typeof data.message === 'string' && data.message.trim() ? data.message.trim() : null,
    failed,
    reportUrl: report,
    raw: rest,
  };
}

@Injectable()
export class VerificamexClient {
  fetchImpl: FetchLike = fetch;

  private get apiKey() {
    return process.env.VERIFICAMEX_API_KEY?.trim() ?? '';
  }
  private get baseUrl() {
    return (process.env.VERIFICAMEX_API_URL?.trim() || 'https://api.verificamex.com').replace(/\/$/, '');
  }

  get problem(): string | null {
    if (!this.apiKey) return 'falta VERIFICAMEX_API_KEY';
    if (!/^https:\/\//i.test(this.baseUrl)) return 'VERIFICAMEX_API_URL debe ser https';
    if (/\s/.test(this.apiKey) || this.apiKey.length < 20) return 'VERIFICAMEX_API_KEY no parece un token de la API de identidad';
    return null;
  }

  get configured(): boolean {
    return this.problem === null;
  }

  private require() {
    const p = this.problem;
    if (p) throw new ServiceUnavailableException(`Verificamex no está configurado: ${p}`);
  }

  private check(res: OutboundResponse, what: string) {
    if (res.status === 401 || res.status === 403) {
      throw new ServiceUnavailableException(`Verificamex rechazó el token (${what}: HTTP ${res.status})`);
    }
    if (res.status === 422) {
      let detail = '';
      try {
        const j = JSON.parse(res.raw.toString('utf8')) as { message?: unknown };
        if (typeof j.message === 'string') detail = `: ${j.message}`;
      } catch {
        /* sin detalle */
      }
      throw new BadGatewayException(`Verificamex no aceptó las fotos${detail}`);
    }
    if (res.status < 200 || res.status >= 300) throw new BadGatewayException(`Verificamex ${what} respondió ${res.status}`);
  }

  /**
   * Validación completa de la INE del firmante con su selfie. Tarda (OCR + fuentes oficiales): hasta 2 minutos.
   * Descarga el certificado en el momento porque su URL caduca en 1 hora.
   */
  async validateIne(p: {
    front: { bytes: Buffer; mime: string };
    back: { bytes: Buffer; mime: string };
    selfie: { bytes: Buffer; mime: string };
  }): Promise<IneValidationResult> {
    this.require();
    const dataUrl = (x: { bytes: Buffer; mime: string }) => `data:${x.mime};base64,${x.bytes.toString('base64')}`;
    const res = await sendOutbound(
      {
        provider: 'verificamex',
        url: `${this.baseUrl}/identity/v2/validations/basic`,
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ine_front: dataUrl(p.front), ine_back: dataUrl(p.back), selfie: dataUrl(p.selfie), qr_validation: false }),
        timeoutMs: 120_000,
      },
      this.fetchImpl,
    );
    this.check(res, 'POST /identity/v2/validations/basic');
    const parsed = parseIneValidation(parseJson<unknown>(res, 'Verificamex validación de INE'));
    let certificate: Buffer | null = null;
    if (parsed.reportUrl) {
      try {
        const pdf = await sendOutbound({ provider: 'verificamex', url: parsed.reportUrl, method: 'GET', timeoutMs: 30_000 }, this.fetchImpl);
        if (pdf.status === 200 && pdf.raw.subarray(0, 5).toString('latin1') === '%PDF-') certificate = pdf.raw;
      } catch {
        certificate = null;
      }
    }
    const { reportUrl: _url, ...rest } = parsed;
    return { ...rest, certificate };
  }
}
