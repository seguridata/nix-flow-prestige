"use client";

import { useState } from "react";
import { RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OtpStep } from "@/components/signature/ceremony-steps";
import { PasskeyStep } from "@/components/signature/signing-parts";
import type { SigningSessionHandle } from "@/hooks/use-signing-session";
import { sessionUntil } from "@/services/signing-session-service";
import type { OtpChannel } from "@/libs/types";

/**
 * Passkey y código de la sesión de firma: se verifican una vez y valen para cada documento del lote (y cada paso de
 * su regla) hasta que la sesión venza. Lo usan la firma de un documento, la de varios juntos y el portal externo.
 */
export function SessionChecks({
  handle,
  needsPasskey,
  passkeyRequired,
  otpChannels,
}: {
  handle: SigningSessionHandle;
  needsPasskey: boolean;
  /** La solicitud exige passkey además del método (texto del paso). */
  passkeyRequired: boolean;
  otpChannels: OtpChannel[];
}) {
  const { session, error, opening } = handle;
  const [verifying, setVerifying] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const channels = [...new Set(otpChannels.filter((c): c is "EMAIL" | "TOTP" => c === "EMAIL" || c === "TOTP"))];
  if (!needsPasskey && channels.length === 0) return null;

  if (!session) {
    return error ? (
      <section className="space-y-2 rounded-[20px] bg-background p-5 shadow-[inset_0_0_0_1px_#dfe3da]">
        <p role="alert" className="text-sm text-destructive">
          No se pudo preparar la verificación: {error}
        </p>
        <Button type="button" variant="outline" size="sm" disabled={opening} onClick={() => void handle.reopen()}>
          <RotateCcw /> Reintentar
        </Button>
      </section>
    ) : (
      <p className="text-sm text-muted-foreground" role="status">
        Preparando la verificación…
      </p>
    );
  }

  if (!session.live) {
    return (
      <section className="space-y-2 rounded-[20px] bg-background p-5 shadow-[inset_0_0_0_1px_#dfe3da]">
        <p className="text-sm font-medium">Tu verificación venció</p>
        <p className="text-sm text-muted-foreground">Por seguridad dura un tiempo limitado. Verifica de nuevo para seguir firmando.</p>
        <Button type="button" size="lg" className="w-full" disabled={opening} onClick={() => void handle.reopen()}>
          <RotateCcw /> Verificar de nuevo
        </Button>
      </section>
    );
  }

  const until = sessionUntil(session).replace(/\.$/, ""); // «a.m.» ya trae su punto
  const many = session.items.length > 1;
  const note = many
    ? `Vale para tus ${session.items.length} documentos pendientes hasta las ${until}.`
    : `Vale para todas las firmas de este documento hasta las ${until}.`;

  async function verifyPasskey() {
    setVerifying(true);
    setPasskeyError(null);
    try {
      await handle.verifyPasskey();
    } catch (e) {
      setPasskeyError((e as Error).message);
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2 text-sm text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div>
          <p>
            Verificas tu identidad una sola vez. {note} Cada documento se firma solo cuando tú lo decidas.
          </p>
          {many ? (
            <details className="mt-1">
              <summary className="cursor-pointer text-foreground underline-offset-4 hover:underline">Ver los documentos</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {session.items.map((i) => (
                  <li key={i.signatureRequestId} className="break-words">
                    {i.filename}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </div>
      {channels.map((channel) => (
        <OtpStep
          key={channel}
          channel={channel}
          emailOtpAvailable={session.emailOtpAvailable}
          totpEnrolled={session.totpEnrolled}
          verified={session.otp.some((o) => o.channel === channel && o.verified)}
          verifiedNote={`Ya no te lo volveremos a pedir. ${note}`}
          send={handle.sendOtp}
          verify={(code, challengeId) => handle.verifyOtp(code, challengeId, channel)}
        />
      ))}
      {needsPasskey ? (
        <PasskeyStep
          required={passkeyRequired}
          verified={session.passkeyVerified}
          verifying={verifying}
          error={passkeyError}
          onVerify={verifyPasskey}
        />
      ) : null}
    </div>
  );
}
