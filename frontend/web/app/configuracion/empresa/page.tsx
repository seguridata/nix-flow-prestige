"use client";

import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { BrandingForm, PlanUsage, TenantExport } from "@/components/settings/tenant-settings";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/store/session-store";
import { fetchBranding, fetchQuotas } from "@/services/tenant-settings-service";

/**
 * Tu empresa: la marca con la que tus firmantes reciben los correos y ven el portal de firma, y el uso de tu plan.
 * Las cuotas las fija el operador de la plataforma; aquí solo se consultan.
 */
export default function EmpresaPage() {
  const { tenantId } = useSession();
  const branding = useQuery({ queryKey: ["tenant-branding", tenantId], queryFn: () => fetchBranding(tenantId) });
  const quotas = useQuery({ queryKey: ["tenant-quotas", tenantId], queryFn: () => fetchQuotas(tenantId) });

  return (
    <AppShell title="Tu empresa">
      <div className="mx-auto max-w-3xl">
        <PageHeader
          back={{ href: "/configuracion", label: "Configuración" }}
          title="Tu empresa"
          description="La marca que ven tus firmantes en los correos y en el portal de firma, y el uso de tu plan."
        />
        <div className="flex flex-col gap-8">
          {branding.isLoading ? (
            <Skeleton className="h-96 rounded-lg" />
          ) : branding.isError ? (
            <p role="alert" className="text-sm text-destructive">
              No se pudo cargar la marca: {(branding.error as Error).message}
            </p>
          ) : (
            <BrandingForm key={branding.dataUpdatedAt} tenant={tenantId} current={branding.data!} />
          )}
          <PlanUsage query={quotas} />
          <TenantExport tenant={tenantId} />
        </div>
      </div>
    </AppShell>
  );
}

