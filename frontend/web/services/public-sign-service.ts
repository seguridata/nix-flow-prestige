import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { buildConsentPayload, buildPublicRejectPayload, buildSignPayload } from "@/services/payloads";
import type { BeginResult } from "@/libs/multilateral-flow";

const BASE = "/api/public-sign";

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
  order: string | null;
  status: string | null;
  myStatus: string | null;
  signerName: string | null;
  requestedByName: string | null;
  requirePasskey: boolean;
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

/** El BFF toma IP y user-agent de la conexión; el cuerpo va vacío (ConsentAcceptDto). */
export function acceptPublicConsent(token: string) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/consent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildConsentPayload()),
  }).then(parse);
}

export function signPublicLink(
  token: string,
  body: {
    method: string;
    consentAccepted?: boolean;
    biometricSessionId?: string;
    passkeyAssertionId?: string;
    /** MULTILATERAL: el PKCS#7 que firmó el navegador (base64). Nunca viaja junto a un trazo. */
    multilateralPkcs7?: string;
  },
  autograph?: Blob,
) {
  const url = `${BASE}/${encodeURIComponent(token)}/sign`;
  body = buildSignPayload(body);
  if (autograph) {
    const form = new FormData();
    form.append("file", autograph, "trazo.png");
    form.append("method", body.method);
    if (body.consentAccepted !== undefined) form.append("consentAccepted", String(body.consentAccepted));
    if (body.biometricSessionId) form.append("biometricSessionId", body.biometricSessionId);
    if (body.passkeyAssertionId) form.append("passkeyAssertionId", body.passkeyAssertionId);
    return fetch(url, { method: "POST", body: form }).then(parse);
  }
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(parse);
}

/**
 * Firma multilateral, paso 1 desde el portal: manda SOLO el certificado público (PEM en base64) y recibe el hash
 * que el navegador debe firmar, o `registered`. No consume el enlace. La llave nunca viaja.
 */
export function beginPublicMultilateral(token: string, certificateB64: string, passkeyAssertionId?: string) {
  return fetch(`${BASE}/${encodeURIComponent(token)}/multilateral/begin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ certificate: certificateB64, ...(passkeyAssertionId ? { passkeyAssertionId } : {}) }),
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
