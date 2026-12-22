import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { buildConsentPayload, buildPublicRejectPayload, buildSignForm, buildSignPayload, type SignPayloadInput } from "@/services/payloads";
import type { BeginResult } from "@/libs/multilateral-flow";

const BASE = "/api/public-sign";

/** Marca del tenant que envía la solicitud (la valida el BFF al guardarla). */
export interface TenantBranding {
  displayName: string;
  primaryColor: string;
  accentColor: string;
  logoDataUrl?: string;
  supportEmail?: string;
  source: "tenant" | "default";
}

export interface PublicLinkContext {
  purpose: string;
  signerId: string;
  signatureRequestId: string | null;
  expiresAt: string;
  documentId: string | null;
  documentTitle: string | null;
  methods: string[];
  /** Métodos usables hoy según la regla del firmante y el estado del PDF; puede no venir. */
  allowedMethodsNow?: string[];
  /** ADR-009 — pasos de la regla que aún le faltan (cada paso: basta uno de sus métodos). */
  pendingSteps?: string[][];
  /** Regla completa del firmante y los métodos que ya cumplió (para «paso 2 de 3»). */
  ruleSteps?: string[][];
  completedMethods?: string[];
  order: string | null;
  status: string | null;
  myStatus: string | null;
  signerName: string | null;
  requestedByName: string | null;
  requirePasskey: boolean;
  /** Código antes de firmar: correo o app autenticadora. */
  otpChannel?: "NONE" | "EMAIL" | "TOTP";
  /** Pide escanear la INE (evidencia sin validar). */
  requireIdScan?: boolean;
  /** Pide validar la INE con el proveedor. */
  requireIneValidation?: boolean;
  /** Pide prueba de vida. */
  requireLiveness?: boolean;
  /** Marca del tenant; un BFF anterior no la manda. */
  branding?: TenantBranding;
}

/** Error HTTP del portal público; conserva el status para mensajes específicos. */
export class PublicLinkError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Código del BFF (por ejemplo `MULTILATERAL_HASH_STALE`), si lo trae. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "PublicLinkError";
  }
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
    const body = json as { message?: string; error?: string };
    throw new PublicLinkError(body.message ?? `Error ${res.status}`, res.status, typeof body.error === "string" ? body.error : undefined);
  }
  return json as T;
}

export function resolvePublicLink(token: string) {
  return fetch(`${BASE}/${encodeURIComponent(token)}`, { cache: "no-store" }).then(
    parse<PublicLinkContext>,
  );
}

/** El PDF por firmar, para leerlo antes de firmar. Pedirlo no consume el enlace. */
export function publicDocumentUrl(token: string) {
  return `${BASE}/${encodeURIComponent(token)}/document`;
}

/** El BFF toma IP y user-agent de la conexión; el cuerpo va vacío (ConsentAcceptDto). */
export function acceptPublicConsent(token: string) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/consent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildConsentPayload()),
  }).then(parse);
}

export function signPublicLink(token: string, body: SignPayloadInput, autograph?: Blob, dynamicSignature?: string | null) {
  const url = `${BASE}/${encodeURIComponent(token)}/sign`;
  if (autograph) return fetch(url, { method: "POST", body: buildSignForm(body, autograph, dynamicSignature) }).then(parse);
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildSignPayload(body)),
  }).then(parse);
}

/**
 * Firma multilateral, paso 1 desde el portal: manda SOLO el certificado público (PEM en base64) y recibe el hash
 * que el navegador debe firmar, o `registered`. No consume el enlace. La llave nunca viaja.
 */
export function beginPublicMultilateral(
  token: string,
  certificateB64: string,
  passkeyAssertionId?: string,
  otpVerificationId?: string,
  signingSessionId?: string,
) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/multilateral/begin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      certificate: certificateB64,
      ...(passkeyAssertionId ? { passkeyAssertionId } : {}),
      ...(otpVerificationId ? { otpVerificationId } : {}),
      ...(signingSessionId ? { signingSessionId } : {}),
    }),
  }).then(parse<BeginResult>);
}

export function beginPasskey(token: string) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/passkey/begin`, { method: "POST" }).then(
    parse<{ assertionId: string; options: PublicKeyCredentialRequestOptionsJSON }>,
  );
}

export function finishPasskey(token: string, assertionId: string, response: unknown) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/passkey/finish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ assertionId, response }),
  }).then(parse<{ ok: true }>);
}

/** Rechaza la solicitud desde el portal; el firmante lo deriva el BFF del enlace. */
export function rejectPublicLink(token: string, reason?: string) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/reject`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildPublicRejectPayload(reason)),
  }).then(parse<{ status: string }>);
}
