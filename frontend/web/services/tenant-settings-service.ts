import { apiClient } from "./api-client";
import type { TenantBranding } from "./public-sign-service";

export interface TenantQuotaSummary {
  limits: { maxMembers?: number; maxSignatureRequestsPerMonth?: number; maxStorageBytes?: number };
  usage: { tenant: string; members: number; signatureRequestsThisMonth: number; storageBytes: number };
}

export type BrandingInput = Pick<TenantBranding, "displayName" | "primaryColor" | "accentColor"> &
  Partial<Pick<TenantBranding, "logoDataUrl" | "supportEmail">>;

const base = (tenant: string) => `/admin/tenants/${encodeURIComponent(tenant)}`;

export const fetchBranding = (tenant: string) => apiClient.get<TenantBranding>(`${base(tenant)}/branding`);
export const saveBranding = (tenant: string, value: BrandingInput) =>
  apiClient.put(`${base(tenant)}/policies`, { key: "tenant.branding", value });
export const fetchQuotas = (tenant: string) => apiClient.get<TenantQuotaSummary>(`${base(tenant)}/quotas`);

/** Descarga directa (el proxy del BFF pone la sesión): ZIP con datos, archivos y manifiesto firmado. */
export const tenantExportUrl = (tenant: string, opts: { files?: boolean } = {}) =>
  `/api/bff${base(tenant)}/export${opts.files === false ? "?archivos=false" : ""}`;
