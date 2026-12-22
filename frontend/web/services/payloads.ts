/**
 * Constructores puros de los cuerpos que el frontend manda al BFF.
 *
 * El BFF usa ValidationPipe global con whitelist + forbidNonWhitelisted: cualquier
 * campo extra devuelve 400. El actor (autor, firmante, solicitante) SIEMPRE sale
 * del token en el servidor, nunca del cliente. Los tests de contrato
 * (`__tests__/contracts/payloads.test.ts`) verifican estas formas contra los DTO.
 */

/** DTO: backend/bff/src/collaboration/collaboration.controller.ts (AddCommentDto). */
export function buildCommentPayload(body: string) {
  return { body };
}

/** DTO: backend/bff/src/signature-requests/dto.ts (DelegateDto). */
export function buildDelegatePayload(toSignerId: string, toName?: string) {
  const name = toName?.trim();
  return { toSignerId: toSignerId.trim(), ...(name ? { toName: name } : {}) };
}

/** DTO: backend/bff/src/onboarding/dto.ts (CreateOnboardingDto). */
export function buildOnboardingCreatePayload(form: {
  fullName: string;
  givenNames?: string;
  lastName?: string;
  secondLastName?: string;
  email: string;
  curp?: string;
  rfc?: string;
  kind?: "EMPLEADO" | "PROVEEDOR" | "CLIENTE";
}) {
  const out: {
    fullName: string;
    givenNames?: string;
    lastName?: string;
    secondLastName?: string;
    email: string;
    curp?: string;
    rfc?: string;
    kind?: "EMPLEADO" | "PROVEEDOR" | "CLIENTE";
    biometricConsent: true;
  } = { fullName: form.fullName, email: form.email, biometricConsent: true };
  if (form.givenNames?.trim()) out.givenNames = form.givenNames.trim();
  if (form.lastName?.trim()) out.lastName = form.lastName.trim();
  if (form.secondLastName?.trim()) out.secondLastName = form.secondLastName.trim();
  if (form.curp) out.curp = form.curp;
  if (form.rfc) out.rfc = form.rfc;
  if (form.kind) out.kind = form.kind;
  return out;
}

type OnboardingEditable = { kind: string; fullName: string; email: string; curp?: string | null; rfc?: string | null };

/**
 * DTO: backend/bff/src/onboarding/dto.ts (UpdateOnboardingDto). Solo viaja lo que cambió respecto a `before`;
 * CURP o RFC vacíos viajan como "" para borrarlos.
 */
export function buildOnboardingUpdatePayload(before: OnboardingEditable, form: OnboardingEditable) {
  const out: { kind?: "EMPLEADO" | "PROVEEDOR" | "CLIENTE"; fullName?: string; email?: string; curp?: string; rfc?: string } = {};
  const fullName = form.fullName.trim().replace(/\s+/g, " ");
  const email = form.email.trim().toLowerCase();
  const curp = (form.curp ?? "").trim().toUpperCase();
  const rfc = (form.rfc ?? "").trim().toUpperCase();
  if (form.kind !== before.kind) out.kind = form.kind as "EMPLEADO" | "PROVEEDOR" | "CLIENTE";
  if (fullName !== before.fullName) out.fullName = fullName;
  if (email !== before.email.toLowerCase()) out.email = email;
  if (curp !== (before.curp ?? "")) out.curp = curp;
  if (rfc !== (before.rfc ?? "")) out.rfc = rfc;
  return out;
}

/**
 * DTO: backend/bff/src/onboarding/dto.ts (EnableOnboardingDto). Aprobar en la mesa declara que la INE se cotejó;
 * `seenUpdatedAt` es la versión del alta que la persona tenía en pantalla.
 */
export function buildOnboardingEnablePayload(opts: { override?: boolean; notes?: string; seenUpdatedAt?: string } = {}) {
  const notes = opts.notes?.trim();
  return {
    ineReviewed: true,
    ...(opts.override ? { override: true } : {}),
    ...(notes ? { notes } : {}),
    ...(opts.seenUpdatedAt ? { seenUpdatedAt: opts.seenUpdatedAt } : {}),
  };
}

/** DTO: RejectOnboardingDto (notes, seenUpdatedAt). */
export function buildOnboardingRejectPayload(opts: { notes: string; seenUpdatedAt?: string }) {
  return { notes: opts.notes.trim(), ...(opts.seenUpdatedAt ? { seenUpdatedAt: opts.seenUpdatedAt } : {}) };
}

/** DTO: RequestCorrectionDto (items, notes, seenUpdatedAt). */
export function buildOnboardingCorrectionPayload(opts: { items: string[]; notes: string; seenUpdatedAt?: string }) {
  return { items: opts.items, ...buildOnboardingRejectPayload(opts) };
}

/** Campos de `SignActionDto` que manda el frontend (el firmante sale del token o del enlace). */
export interface SignPayloadInput {
  method: string;
  consentAccepted?: boolean;
  biometricSessionId?: string;
  passkeyAssertionId?: string;
  /** Verificación OTP (correo o app) que se gasta en esta firma. */
  otpVerificationId?: string;
  /** Sesión de firma ya verificada (passkey y código una vez para el lote): sustituye a los dos de arriba. */
  signingSessionId?: string;
  /**
   * Solo con el método MULTILATERAL: el PKCS#7 que firmó el navegador, en base64. La llave y la contraseña NUNCA
   * forman parte del payload (se quedan en el navegador).
   */
  multilateralPkcs7?: string;
  /** Solo SSH: contenido del `.sig` de `ssh-keygen -Y sign`. */
  sshSignature?: string;
  /** Solo VIDEOFIRMA: reto con la frase ya verificada. */
  videoChallengeId?: string;
}

/** DTO: backend/bff/src/signature-requests/dto.ts (SignActionDto / PasskeyFinishDto). */
export function buildSignPayload(body: SignPayloadInput): SignPayloadInput {
  const out: SignPayloadInput = { method: body.method };
  if (body.consentAccepted !== undefined) out.consentAccepted = body.consentAccepted;
  if (body.biometricSessionId) out.biometricSessionId = body.biometricSessionId;
  if (body.passkeyAssertionId) out.passkeyAssertionId = body.passkeyAssertionId;
  if (body.otpVerificationId) out.otpVerificationId = body.otpVerificationId;
  if (body.signingSessionId) out.signingSessionId = body.signingSessionId;
  if (body.method === "MULTILATERAL" && body.multilateralPkcs7) out.multilateralPkcs7 = body.multilateralPkcs7;
  if (body.method === "SSH" && body.sshSignature?.trim()) out.sshSignature = body.sshSignature.trim();
  if (body.method === "VIDEOFIRMA" && body.videoChallengeId) out.videoChallengeId = body.videoChallengeId;
  return out;
}

/**
 * Firma AUTÓGRAFA en multipart: el PNG del trazo (`file`) y, si lo hay, el trazo dinámico (`dynamicSignature`,
 * JSON `prestige-dynsig/v1`) más los campos de verificación.
 */
export function buildSignForm(body: SignPayloadInput, autograph: Blob, dynamicSignature?: string | null): FormData {
  const clean = buildSignPayload(body);
  const form = new FormData();
  form.append("file", autograph, "trazo.png");
  form.append("method", clean.method);
  if (clean.consentAccepted !== undefined) form.append("consentAccepted", String(clean.consentAccepted));
  if (clean.biometricSessionId) form.append("biometricSessionId", clean.biometricSessionId);
  if (clean.passkeyAssertionId) form.append("passkeyAssertionId", clean.passkeyAssertionId);
  if (clean.otpVerificationId) form.append("otpVerificationId", clean.otpVerificationId);
  if (clean.signingSessionId) form.append("signingSessionId", clean.signingSessionId);
  if (dynamicSignature) form.append("dynamicSignature", dynamicSignature);
  return form;
}

/**
 * DTO: ConsentAcceptDto (vacío). La IP y el user-agent los toma el servidor de
 * la conexión; mandarlos desde el cliente provoca 400.
 */
export function buildConsentPayload() {
  return {};
}

/**
 * DTO: backend/bff/src/signature-requests/dto.ts (PublicRejectDto: reason, máx 500).
 * El firmante sale del enlace; nunca se manda signerId.
 */
export function buildPublicRejectPayload(reason?: string) {
  const r = reason?.trim().slice(0, 500);
  return r ? { reason: r } : {};
}
