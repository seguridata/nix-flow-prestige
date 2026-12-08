import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useSigningSession } from "@/hooks/use-signing-session";
import { sessionSatisfies, type SigningSessionApi, type SigningSessionStatus } from "@/services/signing-session-service";

const status = (over: Partial<SigningSessionStatus> = {}): SigningSessionStatus => ({
  id: "ss-1",
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  live: true,
  manifestHash: "m",
  requirePasskey: true,
  passkeyVerified: false,
  otp: [{ channel: "EMAIL", verified: false }],
  emailOtpAvailable: true,
  totpEnrolled: null,
  requireIdScan: false,
  idScanCaptured: true,
  items: [
    { signatureRequestId: "sr-1", documentId: "d1", filename: "a.pdf", documentHash: "h", requestStatus: "PENDIENTE", myStatus: "PENDIENTE" },
    { signatureRequestId: "sr-2", documentId: "d2", filename: "b.pdf", documentHash: "h", requestStatus: "PENDIENTE", myStatus: "PENDIENTE" },
  ],
  ...over,
});

function api(over: Partial<SigningSessionApi> = {}): SigningSessionApi {
  return {
    open: vi.fn(async () => status()),
    status: vi.fn(async () => status({ passkeyVerified: true, otp: [{ channel: "EMAIL", verified: true }] })),
    verifyPasskey: vi.fn(async () => undefined),
    sendOtp: vi.fn(async () => ({ challengeId: "c", sentTo: "x", expiresAt: "" })),
    verifyOtp: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    ...over,
  };
}

beforeEach(() => window.sessionStorage.clear());

describe("useSigningSession", () => {
  it("abre la sesión para todo el lote y la recuerda", async () => {
    const a = api();
    const { result } = renderHook(() => useSigningSession({ api: a, enabled: true, requestIds: ["sr-1", "sr-2"], mustInclude: "sr-1", storageKey: "k" }));
    await waitFor(() => expect(result.current.session?.id).toBe("ss-1"));
    expect(a.open).toHaveBeenCalledWith(["sr-1", "sr-2"]);
    expect(window.sessionStorage.getItem("k")).toBe("ss-1");
  });

  it("en el siguiente documento reutiliza la sesión vigente: no abre otra ni pide verificar de nuevo", async () => {
    window.sessionStorage.setItem("k", "ss-1");
    const a = api();
    const { result } = renderHook(() => useSigningSession({ api: a, enabled: true, requestIds: ["sr-2", "sr-1"], mustInclude: "sr-2", storageKey: "k" }));
    await waitFor(() => expect(result.current.session?.passkeyVerified).toBe(true));
    expect(a.open).not.toHaveBeenCalled();
    expect(sessionSatisfies(result.current.session, { passkey: true, otpChannel: "EMAIL" })).toBe(true);
  });

  it("si la sesión guardada no cubre este documento, abre una nueva", async () => {
    window.sessionStorage.setItem("k", "ss-1");
    const a = api();
    renderHook(() => useSigningSession({ api: a, enabled: true, requestIds: ["sr-3"], mustInclude: "sr-3", storageKey: "k" }));
    await waitFor(() => expect(a.open).toHaveBeenCalledWith(["sr-3"]));
  });

  it("si el lote completo falla, abre al menos la del documento de la pantalla", async () => {
    const open = vi.fn(async (ids: string[]) => {
      if (ids.length > 1) throw new Error("«b.pdf» ya no admite firmas");
      return status({ items: status().items.slice(0, 1) });
    });
    const { result } = renderHook(() => useSigningSession({ api: api({ open }), enabled: true, requestIds: ["sr-1", "sr-2"], mustInclude: "sr-1" }));
    await waitFor(() => expect(result.current.session?.items).toHaveLength(1));
    expect(open).toHaveBeenLastCalledWith(["sr-1"]);
  });

  it("verificar la passkey refresca el estado de la sesión", async () => {
    const a = api();
    const { result } = renderHook(() => useSigningSession({ api: a, enabled: true, requestIds: ["sr-1"] }));
    await waitFor(() => expect(result.current.session).not.toBeNull());
    await act(() => result.current.verifyPasskey());
    expect(a.verifyPasskey).toHaveBeenCalledWith("ss-1");
    expect(result.current.session?.passkeyVerified).toBe(true);
  });
});

describe("sessionSatisfies", () => {
  it("una sesión vencida no satisface nada", () => {
    expect(sessionSatisfies(status({ live: false, passkeyVerified: true }), { passkey: true, otpChannel: null })).toBe(false);
  });
  it("exige el canal de código que pide la solicitud", () => {
    const s = status({ otp: [{ channel: "EMAIL", verified: true }] });
    expect(sessionSatisfies(s, { passkey: false, otpChannel: "EMAIL" })).toBe(true);
    expect(sessionSatisfies(s, { passkey: false, otpChannel: "TOTP" })).toBe(false);
  });
});
