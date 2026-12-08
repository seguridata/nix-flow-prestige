import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { apiClient } from "./api-client";
import { PublicLinkError } from "./public-sign-service";
import type { OtpSent } from "./ceremony-service";
import type { OtpChannel } from "@/libs/types";

/**
 * Sesión de firma: passkey y código se verifican UNA vez para un lote fijo de documentos y valen para firmar cada uno
 * (y cada paso de su regla) mientras la sesión esté vigente. El BFF fija el lote al abrirla.
 */
export interface SigningSessionStatus {
  id: string;
  expiresAt: string;
  /** Vigente y sin cerrar. */
  live: boolean;
  manifestHash: string;
  requirePasskey: boolean;
  passkeyVerified: boolean;
  otp: { channel: Exclude<OtpChannel, "NONE">; verified: boolean }[];
  emailOtpAvailable: boolean;
  totpEnrolled: boolean | null;
  requireIdScan: boolean;
  idScanCaptured: boolean;
  items: {
    signatureRequestId: string;
    documentId: string;
    filename: string;
    documentHash: string;
    requestStatus: string | null;
    myStatus: string | null;
  }[];
}

/** Mismas operaciones para el firmante interno (sesión de Keycloak) y el externo (enlace de un solo uso). */
export interface SigningSessionApi {
  open(signatureRequestIds: string[]): Promise<SigningSessionStatus>;
  status(id: string): Promise<SigningSessionStatus>;
  /** Pide la aserción del lote al navegador (huella / rostro / PIN) y la verifica en el BFF. */
  verifyPasskey(id: string): Promise<void>;
  sendOtp(id: string): Promise<OtpSent>;
  verifyOtp(id: string, code: string, challengeId?: string, channel?: Exclude<OtpChannel, "NONE">): Promise<void>;
  /** INE una vez para todo el lote (solo firmante interno; el portal externo es de un documento). */
  captureId?(id: string, front: Blob, back: Blob): Promise<unknown>;
  close(id: string): Promise<unknown>;
}

type BeginResult = { assertionId: string; options: PublicKeyCredentialRequestOptionsJSON };

function otpBody(code: string, challengeId?: string, channel?: string) {
  return { code, ...(challengeId ? { challengeId } : {}), ...(channel ? { channel } : {}) };
}

export function internalSigningSessionApi(): SigningSessionApi {
  const base = (id: string) => `/signing-sessions/${encodeURIComponent(id)}`;
  return {
    open: (signatureRequestIds) => apiClient.post<SigningSessionStatus>("/signing-sessions", { signatureRequestIds }),
    status: (id) => apiClient.get<SigningSessionStatus>(base(id)),
    verifyPasskey: async (id) => {
      const { assertionId, options } = await apiClient.post<BeginResult>(`${base(id)}/passkey/begin`, {});
      const response = await startAuthentication({ optionsJSON: options });
      await apiClient.post(`${base(id)}/passkey/finish`, { assertionId, response });
    },
    sendOtp: (id) => apiClient.post<OtpSent>(`${base(id)}/otp/send`, {}),
    verifyOtp: async (id, code, challengeId, channel) => {
      await apiClient.post(`${base(id)}/otp/verify`, otpBody(code, challengeId, channel));
    },
    captureId: (id, front, back) => {
      const form = new FormData();
      form.append("front", front, "ine-frente");
      form.append("back", back, "ine-reverso");
      return apiClient.post(`${base(id)}/id-capture`, form);
    },
    close: (id) => apiClient.post(`${base(id)}/close`, {}),
  };
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let json: unknown = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    const body = json as { message?: string | string[]; error?: string };
    const message = Array.isArray(body.message) ? body.message.join(". ") : body.message;
    throw new PublicLinkError(message ?? `Error ${res.status}`, res.status, typeof body.error === "string" ? body.error : undefined);
  }
  return json as T;
}

/** Portal externo: la sesión cubre la solicitud del enlace (todos los pasos de su regla con una verificación). */
export function publicSigningSessionApi(token: string): SigningSessionApi {
  const root = `/api/public-sign/${encodeURIComponent(token)}/session`;
  const post = <T,>(path: string, body?: unknown) =>
    fetch(`${root}${path}`, {
      method: "POST",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }).then(parse<T>);
  const base = (id: string) => `/${encodeURIComponent(id)}`;
  return {
    open: () => post<SigningSessionStatus>(""),
    status: (id) => fetch(`${root}${base(id)}`, { cache: "no-store" }).then(parse<SigningSessionStatus>),
    verifyPasskey: async (id) => {
      const { assertionId, options } = await post<BeginResult>(`${base(id)}/passkey/begin`);
      const response = await startAuthentication({ optionsJSON: options });
      await post(`${base(id)}/passkey/finish`, { assertionId, response });
    },
    sendOtp: (id) => post<OtpSent>(`${base(id)}/otp/send`),
    verifyOtp: async (id, code, challengeId, channel) => {
      await post(`${base(id)}/otp/verify`, otpBody(code, challengeId, channel));
    },
    // El enlace no tiene cierre propio: la sesión vence sola y el enlace se consume al terminar la firma.
    close: async () => undefined,
  };
}

/** ¿La sesión ya cubre lo que pide esta firma? */
export function sessionSatisfies(
  session: SigningSessionStatus | null | undefined,
  needs: { passkey: boolean; otpChannel: OtpChannel | null | undefined },
): boolean {
  if (!session?.live) return false;
  if (needs.passkey && !session.passkeyVerified) return false;
  if (needs.otpChannel && needs.otpChannel !== "NONE" && !session.otp.some((o) => o.channel === needs.otpChannel && o.verified)) return false;
  return true;
}

/** "hasta las 12:40" en hora local. */
export function sessionUntil(session: Pick<SigningSessionStatus, "expiresAt">): string {
  return new Date(session.expiresAt).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });
}

/** Errores del BFF que significan «la sesión ya no sirve, abre otra». */
export function isSessionGone(e: unknown): boolean {
  const code = (e as { code?: string; error?: string; body?: { error?: string } })?.code ?? (e as { body?: { error?: string } })?.body?.error;
  const msg = (e as Error)?.message ?? "";
  return /SIGNING_SESSION_(EXPIRED|CLOSED|SCOPE|HASH)/.test(code ?? "") || /sesión de firma (venció|se cerró)/i.test(msg);
}
