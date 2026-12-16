"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  type MultilateralMaterial,
  needsPassword,
  readCertificateFile,
  readPrivateKeyFile,
} from "@/libs/multilateral-material";

type Slot = "certificatePem" | "privateKeyPem";

/**
 * Certificado (.cer), llave privada (.key) y contraseña de la firma avanzada, como los entrega el SAT para la
 * e.firma; también acepta PEM. Los archivos se leen en el navegador (se normalizan a PEM ahí mismo) y el estado es
 * del padre, que lo limpia al enviar, al cerrar y ante error. La llave nunca sale del navegador.
 */
export function MultilateralFields({
  value,
  onChange,
  disabled,
}: {
  value: MultilateralMaterial;
  onChange: (next: MultilateralMaterial) => void;
  disabled?: boolean;
}) {
  const ids = { cert: useId(), key: useId(), password: useId() };
  const [names, setNames] = useState<Record<Slot, string>>({ certificatePem: "", privateKeyPem: "" });
  const [errors, setErrors] = useState<Record<Slot, string>>({ certificatePem: "", privateKeyPem: "" });
  const inputs = { certificatePem: useRef<HTMLInputElement>(null), privateKeyPem: useRef<HTMLInputElement>(null) };
  const latest = useRef(value);
  latest.current = value;

  // Si el padre limpia el material, también se vacía el selector de archivo del navegador.
  useEffect(() => {
    if (!value.certificatePem && inputs.certificatePem.current) inputs.certificatePem.current.value = "";
    if (!value.privateKeyPem && inputs.privateKeyPem.current) inputs.privateKeyPem.current.value = "";
  }, [value.certificatePem, value.privateKeyPem, inputs.certificatePem, inputs.privateKeyPem]);

  async function load(slot: Slot, file: File | undefined) {
    if (!file) return;
    try {
      const pem = slot === "certificatePem" ? await readCertificateFile(file) : await readPrivateKeyFile(file);
      setErrors((e) => ({ ...e, [slot]: "" }));
      setNames((n) => ({ ...n, [slot]: file.name }));
      onChange({ ...latest.current, [slot]: pem });
    } catch (error) {
      setErrors((e) => ({ ...e, [slot]: error instanceof Error ? error.message : "No se pudo leer el archivo." }));
      if (inputs[slot].current) inputs[slot].current.value = "";
    }
  }

  return (
    <div className="space-y-3 rounded-md border border-border bg-muted/40 p-3">
      <p className="text-xs text-muted-foreground">
        Usa el certificado (.cer) y la llave privada (.key) de tu e.firma, con la contraseña de la llave. Se leen
        en tu navegador y se usan solo para esta firma: la llave y la contraseña no se envían ni se guardan.
      </p>
      <Field
        label="Certificado (.cer)"
        htmlFor={ids.cert}
        error={errors.certificatePem}
        hint={value.certificatePem ? names.certificatePem : undefined}
      >
        <Input
          id={ids.cert}
          ref={inputs.certificatePem}
          type="file"
          accept=".cer,.crt,.der,.pem"
          disabled={disabled}
          onChange={(e) => void load("certificatePem", e.target.files?.[0])}
        />
      </Field>
      <Field
        label="Llave privada (.key)"
        htmlFor={ids.key}
        error={errors.privateKeyPem}
        hint={value.privateKeyPem ? names.privateKeyPem : undefined}
      >
        <Input
          id={ids.key}
          ref={inputs.privateKeyPem}
          type="file"
          accept=".key,.pem"
          disabled={disabled}
          onChange={(e) => void load("privateKeyPem", e.target.files?.[0])}
        />
      </Field>
      <Field label="Contraseña de la llave" htmlFor={ids.password}>
        <Input
          id={ids.password}
          type="password"
          autoComplete="off"
          spellCheck={false}
          required={needsPassword(value.privateKeyPem)}
          disabled={disabled}
          value={value.password}
          onChange={(e) => onChange({ ...latest.current, password: e.target.value })}
        />
      </Field>
    </div>
  );
}
