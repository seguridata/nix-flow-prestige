import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OtpStep, SshStep } from "@/components/signature/ceremony-steps";

describe("OtpStep", () => {
  const props = (over: Partial<Parameters<typeof OtpStep>[0]> = {}) => ({
    channel: "EMAIL" as const,
    emailOtpAvailable: true,
    totpEnrolled: null,
    verified: false,
    send: vi.fn(async () => ({ challengeId: "c1", sentTo: "m•••a@ejemplo.mx", expiresAt: "" })),
    verify: vi.fn(async () => undefined),
    ...over,
  });

  it("correo: envía el código y lo verifica con el reto", async () => {
    const p = props();
    render(<OtpStep {...p} />);
    fireEvent.click(screen.getByRole("button", { name: /Enviarme el código/ }));
    await screen.findByText("m•••a@ejemplo.mx");
    fireEvent.change(screen.getByLabelText("Código de 6 dígitos"), { target: { value: "12a3456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verificar" }));
    await waitFor(() => expect(p.verify).toHaveBeenCalledWith("123456", "c1"));
  });

  it("ya verificado dice hasta cuándo vale y no vuelve a pedir el código", () => {
    render(<OtpStep {...props({ verified: true, verifiedNote: "Vale hasta las 12:40." })} />);
    expect(screen.getByText("Vale hasta las 12:40.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Código de 6 dígitos")).not.toBeInTheDocument();
  });

  it("sin SMTP lo dice en lugar de ofrecer un botón que fallaría", () => {
    render(<OtpStep {...props({ emailOtpAvailable: false })} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/no está configurado/);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("TOTP sin app activada manda a «Mi seguridad»", () => {
    render(<OtpStep {...props({ channel: "TOTP", totpEnrolled: false })} />);
    expect(screen.getByRole("link", { name: /Mi seguridad/ })).toHaveAttribute("href", "/configuracion/seguridad");
  });

  it("muestra el error del servidor si el código es incorrecto", async () => {
    render(<OtpStep {...props({ channel: "TOTP", totpEnrolled: true, verify: vi.fn(async () => Promise.reject(new Error("El código no es correcto"))) })} />);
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
