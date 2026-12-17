"use client";

import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { OTP_OPTIONS } from "@/libs/envelope-template";
import type { OtpChannel } from "@/libs/types";
import type { IdentityProviders } from "@/services/signature-requests-service";

/** Validación de INE (Verificamex) y prueba de vida (Veriff): solo al enviar una solicitud. */
export interface IdentityChecksProps {
  providers: IdentityProviders | undefined;
  requireIneValidation: boolean;
  onRequireIneValidation: (value: boolean) => void;
  requireLiveness: boolean;
  onRequireLiveness: (value: boolean) => void;
}

/**
 * Verificaciones antes de cada firma (ADR-009: candados, no métodos de firma): código OTP por correo o app
 * autenticadora y escaneo de la INE como evidencia (sin validar).
 */
export function VerificationOptions({
  otpChannel,
  onOtpChannel,
  requireIdScan,
  onRequireIdScan,
  identity,
}: {
  otpChannel: OtpChannel;
  onOtpChannel: (value: OtpChannel) => void;
  requireIdScan: boolean;
  onRequireIdScan: (value: boolean) => void;
  identity?: IdentityChecksProps;
}) {
  const hint = OTP_OPTIONS.find((o) => o.value === otpChannel)?.hint;
  return (
    <div className="space-y-5">
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Código de verificación antes de firmar</legend>
        <div className="flex flex-wrap gap-2">
          {OTP_OPTIONS.map(({ value, label }) => (
            <Button
              key={value}
              type="button"
              size="sm"
              aria-pressed={otpChannel === value}
              variant={otpChannel === value ? "default" : "outline"}
              onClick={() => onOtpChannel(value)}
            >
              {otpChannel === value ? <Check /> : null}
              {label}
            </Button>
          ))}
        </div>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </fieldset>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background p-4">
        <div>
          <p id="lbl-ine" className="text-sm font-medium">
            Pedir escaneo de INE
          </p>
          <p className="text-sm text-muted-foreground">
            El firmante fotografía el frente y el reverso. Se guarda cifrado en el expediente como evidencia; todavía no se valida.
          </p>
        </div>
        <Switch aria-labelledby="lbl-ine" checked={requireIdScan} onCheckedChange={onRequireIdScan} />
      </div>

      {identity ? (
        <>
          <ProviderSwitch
            id="lbl-ine-validation"
            title="Validar la INE"
            text="El firmante valida su INE con el proveedor (lectura, lista nominal y RENAPO) antes de firmar."
            status={identity.providers?.VERIFICAMEX}
            checked={identity.requireIneValidation}
            onChange={identity.onRequireIneValidation}
          />
          <ProviderSwitch
            id="lbl-liveness"
            title="Pedir prueba de vida"
            text="El firmante confirma con su cámara que es una persona presente antes de firmar."
            status={identity.providers?.VERIFF}
            checked={identity.requireLiveness}
            onChange={identity.onRequireLiveness}
          />
        </>
      ) : null}
    </div>
  );
}

function ProviderSwitch({
  id,
  title,
  text,
  status,
  checked,
  onChange,
}: {
  id: string;
  title: string;
  text: string;
  status: { configured: boolean; reason: string | null } | undefined;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const off = !status?.configured;
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background p-4">
      <div>
        <p id={id} className="text-sm font-medium">
          {title}
        </p>
        <p className="text-sm text-muted-foreground">{text}</p>
        {status && off ? <p className="text-sm text-muted-foreground">No disponible todavía: falta configurar el proveedor.</p> : null}
      </div>
      <Switch aria-labelledby={id} checked={checked && !off} disabled={off} onCheckedChange={onChange} />
    </div>
  );
}
