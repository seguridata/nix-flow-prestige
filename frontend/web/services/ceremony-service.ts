import { apiClient } from "./api-client";
import { PublicLinkError } from "./public-sign-service";
import type { OtpChannel } from "@/libs/types";

/** Verificación de identidad con proveedor: `ine` (Verificamex) o `liveness` (Veriff, prueba de vida). */
export type IdentityCheck = "ine" | "liveness";
export type IdentityStatus = "CREATED" | "SUBMITTED" | "APPROVED" | "DECLINED" | "RESUBMIT" | "EXPIRED" | "ERROR";

export interface IdentityView {
  provider: "VERIFICAMEX" | "VERIFF";
  status: IdentityStatus | null;
  /** Enlace alojado del proveedor: se abre en pestaña nueva y sin Referer. */
  url: string | null;
  /** Prueba de vida en nuestra pantalla: faltan las tomas de la cara. */
  needsCapture: boolean;
  reason: string | null;
  tries: number;
  canRetry: boolean;
  decidedAt: string | null;
}

/** Lo que exige la solicitud antes de firmar y lo que ya cumplió el firmante (`GET .../ceremony`). */
export interface CeremonyStatus {
  otpChannel: OtpChannel;
  /** Hay SMTP configurado en el BFF (sin él no se puede mandar el código por correo). */
  emailOtpAvailable: boolean;
  /** Solo con TOTP: el usuario ya activó su app autenticadora. */
  totpEnrolled: boolean | null;
  requireIdScan: boolean;
  idScan: { captured: boolean; capturedAt: string | null; validated: boolean };
  requirePasskey: boolean;
  requireIneValidation?: boolean;
  ineValidation?: IdentityView | null;
  requireLiveness?: boolean;
  liveness?: IdentityView | null;
  /**
   * Firma biométrica pendiente: la validación de INE con selfie y, si aplica, la prueba de vida son ESA firma (no un
   * candado previo). `liveness` es null cuando no se exige.
   */
  biometric?: { ineValidation: IdentityView | null; liveness: IdentityView | null } | null;
  /** Método SSH: mensaje exacto a firmar con `ssh-keygen -Y sign`. */
  ssh: { namespace: string; message: string } | null;
  /** Método VIDEOFIRMA: hay servicio de transcripción configurado. */
  videoAvailable: boolean | null;
}

export interface OtpSent {
  challengeId: string;
  sentTo: string;
  expiresAt: string;
}

export interface VideoChallenge {
  challengeId: string;
  phrase: string;
  expiresAt: string;
}

export interface VideoResult {
  matched: boolean;
  score: number;
  threshold: number;
  transcript: string;
}

/** Mismas operaciones para el firmante interno (sesión) y el externo (enlace de un solo uso). */
export interface CeremonyApi {
  status(): Promise<CeremonyStatus>;
  sendOtp(): Promise<OtpSent>;
  verifyOtp(code: string, challengeId?: string): Promise<{ otpVerificationId: string }>;
  captureId(front: Blob, back: Blob): Promise<{ capturedAt: string; validated: false }>;
  videoBegin(): Promise<VideoChallenge>;
  videoUpload(challengeId: string, video: Blob): Promise<VideoResult>;
  identityStart(check: IdentityCheck, restart?: boolean): Promise<IdentityView>;
  livenessCapture(faces: Blob[]): Promise<IdentityView>;
  /** Validación de INE (Verificamex): frente, reverso y selfie. */
  ineCapture(front: Blob, back: Blob, selfie: Blob): Promise<IdentityView>;
}

function facesForm(faces: Blob[]) {
  const form = new FormData();
  faces.forEach((f, i) => form.append("face", f, `toma-${i + 1}.jpg`));
  return form;
}

function ineForm(front: Blob, back: Blob, selfie: Blob) {
  const form = new FormData();
  form.append("front", front, "ine-frente.jpg");
  form.append("back", back, "ine-reverso.jpg");
  form.append("selfie", selfie, "selfie.jpg");
  return form;
}

function idForm(front: Blob, back: Blob) {
  const form = new FormData();
  form.append("front", front, "ine-frente");
  form.append("back", back, "ine-reverso");
  return form;
}

function videoForm(challengeId: string, video: Blob) {
  const form = new FormData();
  form.append("challengeId", challengeId);
  form.append("file", video, video.type.includes("mp4") ? "videofirma.mp4" : "videofirma.webm");
  return form;
}

export function internalCeremonyApi(requestId: string): CeremonyApi {
  const base = `/signature-requests/${encodeURIComponent(requestId)}`;
  return {
    status: () => apiClient.get<CeremonyStatus>(`${base}/ceremony`),
    sendOtp: () => apiClient.post<OtpSent>(`${base}/otp/send`, {}),
    verifyOtp: (code, challengeId) =>
      apiClient.post<{ otpVerificationId: string }>(`${base}/otp/verify`, { code, ...(challengeId ? { challengeId } : {}) }),
    captureId: (front, back) => apiClient.post(`${base}/id-capture`, idForm(front, back)),
    videoBegin: () => apiClient.post<VideoChallenge>(`${base}/video/begin`, {}),
    videoUpload: (challengeId, video) => apiClient.post<VideoResult>(`${base}/video/upload`, videoForm(challengeId, video)),
    identityStart: (check, restart) => apiClient.post<IdentityView>(`${base}/identity/${check}/start`, { restart: Boolean(restart) }),
    livenessCapture: (faces) => apiClient.post<IdentityView>(`${base}/identity/liveness/capture`, facesForm(faces)),
    ineCapture: (front, back, selfie) => apiClient.post<IdentityView>(`${base}/identity/ine/capture`, ineForm(front, back, selfie)),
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

export function publicCeremonyApi(token: string): CeremonyApi {
  const base = `/api/public-sign/${encodeURIComponent(token)}`;
  const post = <T,>(path: string, body?: BodyInit, json = false) =>
    fetch(`${base}/${path}`, {
      method: "POST",
      ...(json ? { headers: { "content-type": "application/json" } } : {}),
      body,
    }).then(parse<T>);
  return {
    status: () => fetch(`${base}/ceremony`, { cache: "no-store" }).then(parse<CeremonyStatus>),
    sendOtp: () => post<OtpSent>("otp/send"),
    verifyOtp: (code, challengeId) => post("otp/verify", JSON.stringify({ code, ...(challengeId ? { challengeId } : {}) }), true),
    captureId: (front, back) => post("id-capture", idForm(front, back)),
    videoBegin: () => post<VideoChallenge>("video/begin"),
    videoUpload: (challengeId, video) => post<VideoResult>("video/upload", videoForm(challengeId, video)),
    identityStart: (check, restart) => post<IdentityView>(`identity/${check}/start`, JSON.stringify({ restart: Boolean(restart) }), true),
    livenessCapture: (faces) => post<IdentityView>("identity/liveness/capture", facesForm(faces)),
    ineCapture: (front, back, selfie) => post<IdentityView>("identity/ine/capture", ineForm(front, back, selfie)),
  };
}
