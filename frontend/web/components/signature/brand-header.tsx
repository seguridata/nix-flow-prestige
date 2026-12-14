import type { TenantBranding } from "@/services/public-sign-service";

const HEX = /^#[0-9a-fA-F]{6}$/;
const LOGO = /^data:image\/(png|jpeg|webp);base64,/;

/**
 * Encabezado del portal del firmante. Con la marca del tenant que envía, muestra su logo y nombre, y Prestige queda
 * como «firma con Prestige»; sin ella (o mientras carga), la marca de Prestige. El color del tenant solo dibuja la
 * línea inferior: el resto del portal conserva la paleta de Prestige.
 */
export function BrandHeader({ branding }: { branding?: TenantBranding | null }) {
  const tenant = branding?.source === "tenant" ? branding : null;
  const line = tenant && HEX.test(tenant.primaryColor) ? tenant.primaryColor : undefined;
  const logo = tenant?.logoDataUrl && LOGO.test(tenant.logoDataUrl) ? tenant.logoDataUrl : "/brand/seguridata-logo.png";
  return (
    <header
      className="mb-6 flex items-center gap-2.5 border-b border-border pb-4"
      style={line ? { borderBottomColor: line, borderBottomWidth: 2 } : undefined}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- data URL validada; next/image no la optimiza */}
      <img src={logo} alt="" className="size-8 rounded-md object-contain" width={32} height={32} />
      <span className="flex flex-col leading-none">
        <span className="text-[17px] font-semibold tracking-tight">{tenant ? tenant.displayName : "Prestige"}</span>
        <span className="mt-0.5 text-xs text-muted-foreground">{tenant ? "firma con Prestige · SeguriData" : "por SeguriData"}</span>
      </span>
    </header>
  );
}

/** Contacto del tenant al pie del portal, si lo definió. */
export function BrandSupport({ branding }: { branding?: TenantBranding | null }) {
  if (branding?.source !== "tenant" || !branding.supportEmail) return null;
  return (
    <p className="mt-8 text-center text-xs text-muted-foreground">
      ¿Dudas sobre este documento? Escribe a{" "}
      <a className="underline underline-offset-2" href={`mailto:${branding.supportEmail}`}>
        {branding.supportEmail}
      </a>
    </p>
  );
}
