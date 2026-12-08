import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OtpStep, SshStep } from "@/components/signature/ceremony-steps";
import type { CeremonyApi, CeremonyStatus } from "@/services/ceremony-service";

const base: CeremonyStatus = {
  otpChannel: "EMAIL",
  emailOtpAvailable: true,
  totpEnrolled: null,
  requireIdScan: false,
  idScan: { captured: false, capturedAt: null, validated: false },
  requirePasskey: false,
  ssh: null,
  videoAvailable: null,
};

function api(overrides: Partial<CeremonyApi> = {}): CeremonyApi {
  return {
    status: vi.fn(),
    sendOtp: vi.fn(async () => ({ challengeId: "c1", sentTo: "m•••a@ejemplo.mx", expiresAt: "" })),
    verifyOtp: vi.fn(async () => ({ otpVerificationId: "v1" })),
    captureId: vi.fn(),
    videoBegin: vi.fn(),
    videoUpload: vi.fn(),
    ...overrides,
  } as CeremonyApi;
}

describe("OtpStep", () => {
  it("correo: envía el código, lo verifica con el reto y entrega la verificación", async () => {
    const a = api();
    const onVerified = vi.fn();
    render(<OtpStep api={a} status={base} verified={false} onVerified={onVerified} />);
    fireEvent.click(screen.getByRole("button", { name: /Enviarme el código/ }));
    await screen.findByText("m•••a@ejemplo.mx");
    fireEvent.change(screen.getByLabelText("Código de 6 dígitos"), { target: { value: "12a3456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verificar" }));
    await waitFor(() => expect(onVerified).toHaveBeenCalledWith("v1"));
    expect(a.verifyOtp).toHaveBeenCalledWith("123456", "c1");
  });

  it("sin SMTP lo dice en lugar de ofrecer un botón que fallaría", () => {
    render(<OtpStep api={api()} status={{ ...base, emailOtpAvailable: false }} verified={false} onVerified={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/no está configurado/);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("TOTP sin app activada manda a «Mi seguridad»", () => {
    render(<OtpStep api={api()} status={{ ...base, otpChannel: "TOTP", totpEnrolled: false }} verified={false} onVerified={vi.fn()} />);
    expect(screen.getByRole("link", { name: /Mi seguridad/ })).toHaveAttribute("href", "/mi-seguridad");
  });

  it("muestra el error del servidor si el código es incorrecto", async () => {
    const a = api({ verifyOtp: vi.fn(async () => Promise.reject(new Error("El código no es correcto"))) });
    render(<OtpStep api={a} status={{ ...base, otpChannel: "TOTP", totpEnrolled: true }} verified={false} onVerified={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Código de 6 dígitos"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Verificar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("El código no es correcto");
  });
});

describe("SshStep", () => {
  it("muestra el comando con el namespace y avisa si lo pegado no es una firma SSH", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SshStep ssh={{ namespace: "prestige-firma@seguridata", message: "m\n" }} value="" onChange={onChange} />);
    expect(screen.getByText(/-n prestige-firma@seguridata/)).toBeInTheDocument();
    rerender(<SshStep ssh={{ namespace: "prestige-firma@seguridata", message: "m\n" }} value="hola" onChange={onChange} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/no parece una firma SSH/);
  });
});
