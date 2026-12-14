import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  type MultilateralState,
  UnexpectedResponseError,
  parseCreate,
  parseFinalize,
  parseHash,
  parseLogin,
  parseStatus,
  parseUpdate,
} from './multilateral-responses';

export type { MultilateralState };

interface Config {
  baseUrl: string;
  statusBaseUrl: string;
  user: string;
  password: string;
  timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const FALLBACK_TOKEN_TTL_MS = 5 * 60_000;
const TOKEN_SKEW_MS = 30_000;

const trimSlash = (url: string) => url.replace(/\/+$/, '');

function loadConfig(): Config | null {
  const baseUrl = process.env.MULTILATERAL_BASE_URL;
  const user = process.env.MULTILATERAL_USER;
  const password = process.env.MULTILATERAL_PASSWORD;
  if (!baseUrl || !user || !password) return null;
  const timeout = Number(process.env.MULTILATERAL_TIMEOUT_MS);
  return {
    baseUrl: trimSlash(baseUrl),
    statusBaseUrl: trimSlash(process.env.MULTILATERAL_STATUS_BASE_URL || baseUrl),
    user,
    password,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
  };
}

const unavailable = () =>
  new BadGatewayException({ error: 'MULTILATERAL_UNAVAILABLE', message: 'El servicio de firma multilateral no está disponible' });
const rejected = () =>
  new BadGatewayException({ error: 'MULTILATERAL_REJECTED', message: 'El servicio de firma multilateral rechazó la operación' });

/** Fecha de caducidad del JWT (`exp`, en segundos); sin `exp` usa un TTL corto. */
function expiryOf(jwt: string): number {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: number };
    if (typeof payload.exp === 'number') return payload.exp * 1000 - TOKEN_SKEW_MS;
  } catch {
    /* sin exp legible */
  }
  return Date.now() + FALLBACK_TOKEN_TTL_MS;
}

/**
 * Cliente del servicio de firma multilateral (pasos 1, 2, 3, 5, 6 y 7 de la colección; el 4, firmar el hash, lo hace
 * el navegador).
 * Nunca registra ni propaga URLs, credenciales ni el cuerpo de las respuestas: las
 * credenciales viajan en la query del login (así lo exige el servicio) y esa URL no
 * debe salir de aquí.
 */
@Injectable()
export class MultilateralClient {
  private readonly log = new Logger(MultilateralClient.name);
  private readonly config = loadConfig();
  private token?: { value: string; expiresAt: number };

  isConfigured(): boolean {
    return this.config !== null;
  }

  /** `totalSigners`: cuántas firmas tendrá el proceso (el servicio lo exige mayor que cero). */
  async createProcess(filename: string, pdf: Buffer, totalSigners: number): Promise<{ processId: string }> {
    if (!Number.isSafeInteger(totalSigners) || totalSigners < 1) throw new RangeError('totalSigners debe ser un entero positivo');
    const body = await this.call('crear proceso', 'POST', '/multilateral/', {
      data: filename,
      document2Sign: { base64: true, data: pdf.toString('base64'), name: filename },
      hashAlg: 'SHA256',
      processType: 'PDF',
      totalSigners,
    });
    return { processId: this.parse(() => parseCreate(body)) };
  }

  async getHash(processId: string, certificateDer: Buffer): Promise<Buffer> {
    const body = await this.call('obtener hash', 'POST', `/multilateral/getHash/${encodeURIComponent(processId)}`, {
      signerCertificate: { base64: true, data: certificateDer.toString('base64'), evidenceType: 'CERTIFICATE' },
    });
    return this.parse(() => parseHash(body));
  }

  async registerSignature(processId: string, input: { serial: string; pkcs7: Buffer; name: string }): Promise<void> {
    const body = await this.call('registrar firma', 'POST', `/multilateral/update/${encodeURIComponent(processId)}`, {
      serial: input.serial,
      signedMessage: { base64: true, data: input.pkcs7.toString('base64'), name: input.name },
    });
    this.parse(() => parseUpdate(body));
  }

  /**
   * Cierra el proceso (queda `CLOSED`) y devuelve el PDF con las firmas incrustadas y la constancia NOM-151. El `false` final cierra con
   * constancia NOM-151; con `true` el servicio solo devuelve una vista previa con sello de tiempo y NO cierra.
   * OJO: el servicio cierra aunque falten firmas, así que solo se llama tras la del último firmante.
   */
  async finalize(processId: string): Promise<{ signedPdf?: Buffer; nom151?: Buffer }> {
    const body = await this.call('finalizar', 'GET', `/multilateral/finalize/${encodeURIComponent(processId)}/false`);
    return parseFinalize(body);
  }

  async status(processId: string): Promise<{ state: MultilateralState }> {
    const body = await this.call('consultar estado', 'GET', `/multilateral/status/${encodeURIComponent(processId)}`, undefined, true);
    return this.parse(() => parseStatus(body));
  }

  private cfg(): Config {
    if (!this.config) {
      throw new ServiceUnavailableException({
        error: 'MULTILATERAL_NOT_CONFIGURED',
        message: 'La firma multilateral no está configurada',
      });
    }
    return this.config;
  }

  private parse<T>(fn: () => T): T {
    try {
      return fn();
    } catch (error) {
      if (error instanceof UnexpectedResponseError) {
        this.log.warn('Respuesta inesperada del servicio multilateral');
        throw rejected();
      }
      throw error;
    }
  }

  /** `fetch` con tiempo límite; cualquier fallo de red o de tiempo es «no disponible». */
  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(this.cfg().timeoutMs) });
    } catch {
      throw unavailable();
    }
  }

  private async login(): Promise<string> {
    const cfg = this.cfg();
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    const query = new URLSearchParams({ user: cfg.user, password: cfg.password });
    const res = await this.send(`${cfg.baseUrl}/user?${query.toString()}`, { method: 'POST' });
    if (!res.ok) {
      this.log.warn(`Inicio de sesión rechazado (HTTP ${res.status})`);
      throw res.status >= 500 ? unavailable() : rejected();
    }
    const raw: unknown = await res.json().catch(() => null);
    const value = this.parse(() => parseLogin(raw));
    this.token = { value, expiresAt: expiryOf(value) };
    return value;
  }

  private async call(
    step: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    useStatusBase = false,
  ): Promise<unknown> {
    const cfg = this.cfg();
    const url = `${useStatusBase ? cfg.statusBaseUrl : cfg.baseUrl}${path}`;
    const run = async () =>
      this.send(url, {
        method,
        headers: {
          Authorization: `Bearer ${await this.login()}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    let res = await run();
    if (res.status === 401) {
      this.token = undefined;
      res = await run();
    }
    if (!res.ok) {
      this.log.warn(`${step}: HTTP ${res.status}`);
      throw res.status >= 500 ? unavailable() : rejected();
    }
    const raw = await res.text().catch(() => '');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
}
