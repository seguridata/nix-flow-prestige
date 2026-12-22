import type { TenantBranding } from "@/services/public-sign-service";

const HEX = /^#[0-9a-fA-F]{6}$/;
const LOGO = /^data:image\/(png|jpeg|webp);base64,/;

/**
 * Encabezado del portal del firmante. Con la marca del tenant que envía, muestra su logo y nombre, y Prestige queda
 * como «firma con Prestige»; sin ella (o mientras carga), la marca de Prestige. El color del tenant solo dibuja la
 * línea inferior: el resto del portal conserva la paleta de Prestige.
 */
export function BrandHeader({ branding, aside }: { branding?: TenantBranding | null; /** De quién es el enlace y hasta cuándo sirve. */ aside?: string | null }) {
  const tenant = branding?.source === "tenant" ? branding : null;
  const line = tenant && HEX.test(tenant.primaryColor) ? tenant.primaryColor : undefined;
  const logo = tenant?.logoDataUrl && LOGO.test(tenant.logoDataUrl) ? tenant.logoDataUrl : "/brand/seguridata-logo.png";
  return (
    <header
      className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-transparent py-6 min-[106.25rem]:max-w-[1432px]"
      style={line ? { borderBottomColor: line, borderBottomWidth: 2 } : undefined}
    >
      <span className="flex min-w-0 items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- data URL validada; next/image no la optimiza */}
        <img src={logo} alt="" className="size-8 shrink-0 rounded-md object-contain" width={32} height={32} />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[17px] tracking-[-0.01em]">
          <span className="font-semibold">{tenant ? tenant.displayName : "Prestige"}</span>
          <span className="text-muted-foreground">{tenant ? "firma con Prestige por SeguriData" : "por SeguriData"}</span>
        </span>
      </span>
      {aside ? <span className="text-sm text-muted-foreground max-sm:hidden">{aside}</span> : null}
    </header>
  );
}

/** Contacto del tenant al pie del portal, si lo definió. */
export function BrandSupport({ branding }: { branding?: TenantBranding | null }) {
  if (branding?.source !== "tenant" || !branding.supportEmail) return null;
  return (
    <p className="mx-auto mt-14 max-w-[1280px] text-sm text-muted-foreground min-[106.25rem]:max-w-[1432px]">
      ¿Dudas sobre este documento? Escribe a{" "}
      <a className="underline underline-offset-2" href={`mailto:${branding.supportEmail}`}>
        {branding.supportEmail}
      </a>
    </p>
  );
}
