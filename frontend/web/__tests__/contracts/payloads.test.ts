import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCommentPayload,
  buildConsentPayload,
  buildDelegatePayload,
  buildOnboardingCorrectionPayload,
  buildOnboardingCreatePayload,
  buildOnboardingEnablePayload,
  buildOnboardingRejectPayload,
  buildOnboardingUpdatePayload,
  buildPublicRejectPayload,
  buildSignForm,
  buildSignPayload,
} from "@/services/payloads";

/**
 * Listas permitidas copiadas de los DTO del BFF (ValidationPipe con
 * whitelist + forbidNonWhitelisted: un campo extra => 400).
 */
// backend/bff/src/collaboration/collaboration.controller.ts (AddCommentDto)
const COMMENT_KEYS = ["body"];
// backend/bff/src/signature-requests/dto.ts (DelegateDto)
const DELEGATE_KEYS = ["toSignerId", "toName"];
// backend/bff/src/onboarding/dto.ts (CreateOnboardingDto)
const ONBOARDING_CREATE_KEYS = ["kind", "fullName", "givenNames", "lastName", "secondLastName", "email", "curp", "rfc", "biometricConsent"];
// backend/bff/src/onboarding/dto.ts (UpdateOnboardingDto)
const ONBOARDING_UPDATE_KEYS = ["kind", "fullName", "email", "curp", "rfc"];
// backend/bff/src/onboarding/dto.ts (OnboardingActionDto) — verify-ine y reject
const ONBOARDING_REJECT_KEYS = ["notes", "seenUpdatedAt"];
const ONBOARDING_CORRECTION_KEYS = ["items", "notes", "seenUpdatedAt"];
// backend/bff/src/onboarding/dto.ts (EnableOnboardingDto)
const ONBOARDING_ENABLE_KEYS = ["ineReviewed", "override", "notes", "seenUpdatedAt"];
// backend/bff/src/signature-requests/dto.ts (SignActionDto)
const SIGN_KEYS = [
  "method",
  "biometricSessionId",
  "passkeyAssertionId",
  "consentAccepted",
  "multilateralPkcs7",
  "otpVerificationId",
  "signingSessionId",
  "sshSignature",
  "videoChallengeId",
];
// backend/bff/src/signature-requests/dto.ts (ConsentAcceptDto: vacío)
const CONSENT_KEYS: string[] = [];
// backend/bff/src/signature-requests/dto.ts (PublicRejectDto)
const PUBLIC_REJECT_KEYS = ["reason"];

function onlyAllowed(obj: object, allowed: string[]) {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

describe("contratos de payload hacia el BFF", () => {
  it("comentarios: solo body", () => {
    expect(onlyAllowed(buildCommentPayload("hola"), COMMENT_KEYS)).toEqual([]);
  });

  it("delegar: sin fromSignerId", () => {
    const p = buildDelegatePayload(" ana ", " Ana ");
    expect(onlyAllowed(p, DELEGATE_KEYS)).toEqual([]);
    expect(p).toEqual({ toSignerId: "ana", toName: "Ana" });
    expect(buildDelegatePayload("ana", "  ")).toEqual({ toSignerId: "ana" });
  });

  it("onboarding create: sin requestedBy/requestedByName", () => {
    const p = buildOnboardingCreatePayload({
      kind: "EMPLEADO",
      fullName: "Juan Pérez",
      email: "j@x.mx",
      curp: "",
      rfc: "ABC",
    });
    expect(onlyAllowed(p, ONBOARDING_CREATE_KEYS)).toEqual([]);
    expect(p.biometricConsent).toBe(true);
  });

  it("onboarding create: nombre(s) y apellidos viajan separados y sin espacios sobrantes", () => {
    const p = buildOnboardingCreatePayload({
      fullName: "Maya Pamela Perez Flores",
      givenNames: " Maya Pamela ",
      lastName: "Perez",
      secondLastName: "  ",
      email: "m@x.mx",
    });
    expect(onlyAllowed(p, ONBOARDING_CREATE_KEYS)).toEqual([]);
    expect(p).toMatchObject({ givenNames: "Maya Pamela", lastName: "Perez" });
    expect(p).not.toHaveProperty("secondLastName");
  });

  it("onboarding editar: solo lo que cambió, normalizado; CURP vacía viaja como \"\" para borrarla", () => {
    const before = { kind: "EMPLEADO", fullName: "Ana Ruiz", email: "ana@x.mx", curp: "RUAA800101MDFZZN09", rfc: null };
    expect(buildOnboardingUpdatePayload(before, { ...before, fullName: " Ana   Ruiz ", email: "ANA@x.mx" })).toEqual({});
    const p = buildOnboardingUpdatePayload(before, { ...before, kind: "PROVEEDOR", curp: "", rfc: "ruaa800101xx1" });
    expect(onlyAllowed(p, ONBOARDING_UPDATE_KEYS)).toEqual([]);
    expect(p).toEqual({ kind: "PROVEEDOR", curp: "", rfc: "RUAA800101XX1" });
  });

  it("onboarding reject y corrección: solo lo que acepta el DTO, con el motivo recortado", () => {
    const reject = buildOnboardingRejectPayload({ notes: "  La INE no es de esta persona  ", seenUpdatedAt: "2026-12-22T10:00:00.000Z" });
    expect(onlyAllowed(reject, ONBOARDING_REJECT_KEYS)).toEqual([]);
    expect(reject).toEqual({ notes: "La INE no es de esta persona", seenUpdatedAt: "2026-12-22T10:00:00.000Z" });
    const fix = buildOnboardingCorrectionPayload({ items: ["SELFIE"], notes: " Repite la selfie con luz ", seenUpdatedAt: "2026-12-22T10:00:00.000Z" });
    expect(onlyAllowed(fix, ONBOARDING_CORRECTION_KEYS)).toEqual([]);
    expect(fix).toMatchObject({ items: ["SELFIE"], notes: "Repite la selfie con luz" });
  });

  it("onboarding enable: declara que se comparó la INE; la anulación va con motivo", () => {
    expect(buildOnboardingEnablePayload()).toEqual({ ineReviewed: true });
    const o = buildOnboardingEnablePayload({ override: true, notes: "  revisión presencial con INE  ", seenUpdatedAt: "2026-12-22T10:00:00.000Z" });
    expect(onlyAllowed(o, ONBOARDING_ENABLE_KEYS)).toEqual([]);
    expect(o).toMatchObject({ ineReviewed: true, override: true, notes: "revisión presencial con INE" });
  });

  it("sign: solo claves del SignActionDto y descarta extras", () => {
    const dirty = {
      method: "PASSKEY",
      consentAccepted: true,
      passkeyAssertionId: "a1",
      signerId: "evil",
    } as Parameters<typeof buildSignPayload>[0];
    const p = buildSignPayload(dirty);
    expect(onlyAllowed(p, SIGN_KEYS)).toEqual([]);
    expect(p).toEqual({ method: "PASSKEY", consentAccepted: true, passkeyAssertionId: "a1" });
  });

  it("sign SSH / VIDEOFIRMA: cada campo viaja solo con su método, y el OTP con cualquiera", () => {
    const ssh = buildSignPayload({ method: "SSH", sshSignature: "  -----BEGIN SSH SIGNATURE-----\nx\n  ", videoChallengeId: "v1", otpVerificationId: "o1" });
    expect(onlyAllowed(ssh, SIGN_KEYS)).toEqual([]);
    expect(ssh).toEqual({ method: "SSH", sshSignature: "-----BEGIN SSH SIGNATURE-----\nx", otpVerificationId: "o1" });
    const video = buildSignPayload({ method: "VIDEOFIRMA", videoChallengeId: "v1", sshSignature: "x" });
    expect(video).toEqual({ method: "VIDEOFIRMA", videoChallengeId: "v1" });
  });

  it("sign AUTOGRAFA multipart: PNG, trazo dinámico y verificación OTP", () => {
    const form = buildSignForm({ method: "AUTOGRAFA", consentAccepted: true, otpVerificationId: "o1" }, new Blob(["png"]), '{"format":"prestige-dynsig/v1"}');
    expect([...form.keys()].sort()).toEqual(["consentAccepted", "dynamicSignature", "file", "method", "otpVerificationId"]);
    const withSession = buildSignForm({ method: "AUTOGRAFA", consentAccepted: true, signingSessionId: "ss-1" }, new Blob(["png"]));
    expect(withSession.get("signingSessionId")).toBe("ss-1");
    expect(onlyAllowed(buildSignPayload({ method: "ACCEPT", signingSessionId: "ss-1" }), SIGN_KEYS)).toEqual([]);
    expect(form.get("dynamicSignature")).toBe('{"format":"prestige-dynsig/v1"}');
  });

  it("sign MULTILATERAL: solo campos del DTO; el PKCS#7 ya firmado y nada de llave ni contraseña", () => {
    const p = buildSignPayload({ method: "MULTILATERAL", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
    expect(onlyAllowed(p, SIGN_KEYS)).toEqual([]);
    expect(p).toEqual({ method: "MULTILATERAL", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
  });

  it("sign MULTILATERAL: aunque alguien le pase llave, contraseña o certificado, el payload no los lleva", () => {
    const dirty = {
      method: "MULTILATERAL",
      multilateralPkcs7: "UEtDUzc=",
      multilateralPrivateKey: "LLAVE",
      multilateralPassword: "CLAVE",
      multilateralCertificate: "CERT",
      privateKeyPem: "LLAVE",
      password: "CLAVE",
    } as unknown as Parameters<typeof buildSignPayload>[0];
    const text = JSON.stringify(buildSignPayload(dirty));
    for (const secret of ["LLAVE", "CLAVE", "CERT"]) expect(text).not.toContain(secret);
  });

  it("sign: el PKCS#7 solo viaja con el método MULTILATERAL", () => {
    const p = buildSignPayload({ method: "ACCEPT", consentAccepted: true, multilateralPkcs7: "UEtDUzc=" });
    expect(p).toEqual({ method: "ACCEPT", consentAccepted: true });
  });

  it("public reject: solo reason, recortado a 500 y sin signerId", () => {
    expect(onlyAllowed(buildPublicRejectPayload("  no procede "), PUBLIC_REJECT_KEYS)).toEqual([]);
    expect(buildPublicRejectPayload("  no procede ")).toEqual({ reason: "no procede" });
    expect(buildPublicRejectPayload("   ")).toEqual({});
    expect(buildPublicRejectPayload()).toEqual({});
    expect(buildPublicRejectPayload("x".repeat(900)).reason).toHaveLength(500);
  });

  it("consent: cuerpo vacío", () => {
    expect(onlyAllowed(buildConsentPayload(), CONSENT_KEYS)).toEqual([]);
  });
});

describe("servicios usan los constructores", () => {
  afterEach(() => vi.restoreAllMocks());

  it("acceptPublicConsent manda cuerpo vacío", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { acceptPublicConsent } = await import("@/services/public-sign-service");
    await acceptPublicConsent("tok");
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({});
    vi.unstubAllGlobals();
  });

  it("rejectPublicLink va a /reject con solo reason", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"status":"RECHAZADO"}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { rejectPublicLink } = await import("@/services/public-sign-service");
    await rejectPublicLink("tok", " motivo ");
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/public-sign/tok/reject");
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ reason: "motivo" });
    vi.unstubAllGlobals();
  });

  it("signPublicLink filtra claves extra", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { signPublicLink } = await import("@/services/public-sign-service");
    await signPublicLink("tok", {
      method: "ACCEPT",
      consentAccepted: true,
      extra: 1,
    } as unknown as Parameters<typeof signPublicLink>[1]);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(Object.keys(JSON.parse(init.body as string)).filter((k) => !SIGN_KEYS.includes(k))).toEqual([]);
    vi.unstubAllGlobals();
  });
});
