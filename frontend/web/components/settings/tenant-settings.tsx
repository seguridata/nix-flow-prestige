"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BrandHeader } from "@/components/signature/brand-header";
import { control } from "@/components/new/ficha";
import { cn } from "@/libs/utils";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { TenantBranding } from "@/services/public-sign-service";
import { Download } from "lucide-react";
import { saveBranding, tenantExportUrl, type BrandingInput, type TenantQuotaSummary } from "@/services/tenant-settings-service";

const MAX_LOGO_BYTES = 100 * 1024;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const HEX = /^#[0-9a-fA-F]{6}$/;

/** Formulario de marca. Se monta de nuevo (con `key`) cuando cambia la marca guardada. */
export function BrandingForm({ tenant, current }: { tenant: string; current: TenantBranding }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<BrandingInput>(() => toInput(current));
  const [logoError, setLogoError] = useState<string | null>(null);
  const [logoName, setLogoName] = useState<string | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);

  const save = useMutation({
    mutationFn: () => saveBranding(tenant, clean(form)),
    onSuccess: () => {
      toast.success("Marca guardada. Los próximos correos y el portal ya la usan.");
      void qc.invalidateQueries({ queryKey: ["tenant-branding", tenant] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const set = <K extends keyof BrandingInput>(key: K, value: BrandingInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  const nameError = form.displayName.trim() ? null : "Escribe el nombre que verán tus firmantes.";
  const colorError = (c: string) => (HEX.test(c) ? null : "Usa el formato #RRGGBB.");
  const valid = !nameError && !colorError(form.primaryColor) && !colorError(form.accentColor) && !logoError;

  async function onLogo(file: File | undefined) {
    setLogoError(null);
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) return setLogoError("Usa una imagen PNG, JPEG o WebP.");
    if (file.size > MAX_LOGO_BYTES) return setLogoError("El logo debe pesar 100 KB o menos.");
    set("logoDataUrl", await readAsDataUrl(file));
    setLogoName(file.name);
  }

  return (
    <section aria-labelledby="marca-title" className="space-y-6 rounded-[22px] p-5 shadow-[inset_0_0_0_1px_#e3e6e0] sm:p-7">
      <div>
        <h2 id="marca-title" className="text-xl font-medium tracking-[-0.015em]">
          Marca
        </h2>
        <p className="text-sm text-muted-foreground">
          Tus firmantes la ven en el encabezado del portal y en los correos. La firma y la evidencia siguen siendo de Prestige.
        </p>
      </div>

      <div className="rounded-[18px] bg-[#f4f5f2] px-5 pt-5" aria-label="Vista previa">
        <BrandHeader branding={{ ...clean(form), source: "tenant" }} />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Nombre" htmlFor="brand-name" error={nameError} className="sm:col-span-2">
          <Input id="brand-name" maxLength={60} value={form.displayName} onChange={(e) => set("displayName", e.target.value)} />
        </Field>
        <ColorField id="brand-primary" label="Color principal" hint="Encabezado del correo y botones." value={form.primaryColor} error={colorError(form.primaryColor)} onChange={(v) => set("primaryColor", v)} />
        <ColorField id="brand-accent" label="Color de acento" hint="Detalles del correo." value={form.accentColor} error={colorError(form.accentColor)} onChange={(v) => set("accentColor", v)} />
        <Field label="Logo" htmlFor="brand-logo" optional hint="PNG, JPEG o WebP de hasta 100 KB. Solo en el portal: los correos no cargan imágenes." error={logoError}>
          <div className={cn(control, "h-12 gap-3 pl-4 pr-1 focus-within:shadow-[inset_0_0_0_2px_var(--brand-green-ink)]")}>
            <span className={cn("min-w-0 flex-1 truncate", !form.logoDataUrl && "text-muted-foreground")}>{form.logoDataUrl ? (logoName ?? "Logo guardado") : "Aún no hay logo"}</span>
            {form.logoDataUrl ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  set("logoDataUrl", undefined);
                  setLogoName(null);
                }}
              >
                Quitar
              </Button>
            ) : null}
            <input
              ref={logoInput}
              id="brand-logo"
              type="file"
              className="sr-only"
              tabIndex={-1}
              accept={LOGO_TYPES.join(",")}
              onChange={(e) => {
                void onLogo(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button type="button" variant="ghost" className="h-10 bg-foreground/[0.06] px-4 hover:bg-foreground/[0.12]" onClick={() => logoInput.current?.click()}>
              {form.logoDataUrl ? "Cambiar" : "Elegir imagen"}
            </Button>
          </div>
        </Field>
        <Field label="Correo de contacto" htmlFor="brand-support" optional hint="Se muestra al firmante para dudas sobre el documento.">
          <Input id="brand-support" type="email" value={form.supportEmail ?? ""} onChange={(e) => set("supportEmail", e.target.value || undefined)} />
        </Field>
      </div>

      <div className="flex justify-end">
        <Button type="button" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Guardando…" : "Guardar marca"}
        </Button>
      </div>
    </section>
  );
}

function ColorField(props: { id: string; label: string; hint: string; value: string; error: string | null; onChange: (v: string) => void }) {
  return (
    <Field label={props.label} htmlFor={props.id} hint={props.hint} error={props.error}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${props.label}: selector`}
          className="size-12 shrink-0 cursor-pointer rounded-[14px] bg-background p-1.5 shadow-[inset_0_0_0_1px_#858d87] outline-none transition-shadow hover:shadow-[inset_0_0_0_1px_var(--foreground)] focus-visible:shadow-[inset_0_0_0_2px_var(--brand-green-ink)] [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[9px] [&::-webkit-color-swatch]:border-0"
          value={HEX.test(props.value) ? props.value : "#000000"}
          onChange={(e) => props.onChange(e.target.value.toUpperCase())}
        />
        <Input id={props.id} value={props.value} maxLength={7} onChange={(e) => props.onChange(e.target.value)} />
      </div>
    </Field>
  );
}

export function PlanUsage({ query }: { query: { isLoading: boolean; isError: boolean; data?: TenantQuotaSummary; error: unknown } }) {
  if (query.isLoading) return <Skeleton className="h-40 rounded-[22px]" />;
  if (query.isError || !query.data) {
    return (
      <p role="alert" className="text-sm text-destructive">
        No se pudo cargar el uso del plan{query.error instanceof Error ? `: ${query.error.message}` : "."}
      </p>
    );
  }
  const { limits, usage } = query.data;
  const rows = [
    { label: "Usuarios activos", used: usage.members, limit: limits.maxMembers, fmt: String },
    { label: "Solicitudes de firma este mes", used: usage.signatureRequestsThisMonth, limit: limits.maxSignatureRequestsPerMonth, fmt: String },
    { label: "Almacenamiento", used: usage.storageBytes, limit: limits.maxStorageBytes, fmt: formatBytes },
  ];
  return (
    <section aria-labelledby="plan-title" className="space-y-4 rounded-[22px] p-5 shadow-[inset_0_0_0_1px_#e3e6e0] sm:p-7">
      <div>
        <h2 id="plan-title" className="text-xl font-medium tracking-[-0.015em]">
          Uso del plan
        </h2>
        <p className="text-sm text-muted-foreground">Los límites los fija SeguriData. Al llegar a uno, la acción se detiene con un aviso.</p>
      </div>
      <dl className="divide-y divide-border">
        {rows.map((r) => {
          const pct = r.limit ? Math.min(100, Math.round((r.used / r.limit) * 100)) : null;
          return (
            <div key={r.label} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-baseline justify-between gap-4 text-sm">
                <dt className="text-muted-foreground">{r.label}</dt>
                <dd className="font-medium tabular-nums">
                  {r.fmt(r.used)} {r.limit !== undefined ? <span className="text-muted-foreground">de {r.fmt(r.limit)}</span> : <span className="text-muted-foreground">· sin límite</span>}
                </dd>
              </div>
              {pct !== null ? (
                <div className="h-1 overflow-hidden rounded-full bg-muted" role="meter" aria-label={r.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                  <div className={pct >= 90 ? "h-full bg-destructive" : "h-full bg-foreground"} style={{ width: `${pct}%` }} />
                </div>
              ) : null}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function toInput(b: TenantBranding): BrandingInput {
  return {
    displayName: b.source === "tenant" ? b.displayName : "",
    primaryColor: b.primaryColor,
    accentColor: b.accentColor,
    logoDataUrl: b.logoDataUrl,
    supportEmail: b.supportEmail,
  };
}

function clean(f: BrandingInput): BrandingInput {
  return {
    displayName: f.displayName.trim(),
    primaryColor: f.primaryColor.toUpperCase(),
    accentColor: f.accentColor.toUpperCase(),
    ...(f.logoDataUrl ? { logoDataUrl: f.logoDataUrl } : {}),
    ...(f.supportEmail?.trim() ? { supportEmail: f.supportEmail.trim() } : {}),
  };
}

/** Exportar todo: la salida del cliente o un respaldo propio. El ZIP se arma al vuelo; un tenant grande tarda. */
export function TenantExport({ tenant }: { tenant: string }) {
  return (
    <section aria-labelledby="exportar-title" className="space-y-4 rounded-[22px] p-5 shadow-[inset_0_0_0_1px_#e3e6e0] sm:p-7">
      <div>
        <h2 id="exportar-title" className="text-xl font-medium tracking-[-0.015em]">
          Exportar tus datos
        </h2>
        <p className="text-sm text-muted-foreground">
          Un ZIP con todos los registros de tu empresa, los documentos y capturas ya descifrados, y un manifiesto firmado
          con la huella de cada archivo. Los secretos (webhooks, códigos y llaves) no se incluyen.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <a href={tenantExportUrl(tenant)} download>
            <Download /> Descargar todo
          </a>
        </Button>
        <Button asChild variant="outline">
          <a href={tenantExportUrl(tenant, { files: false })} download>
            Solo los datos
          </a>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">La descarga queda registrada en la bitácora.</p>
    </section>
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toLocaleString("es-MX", { maximumFractionDigits: 1 })} ${units[i]}`;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("No se pudo leer el archivo"));
    reader.readAsDataURL(file);
  });
}
