import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TenantIdResolver } from '../prisma/tenant-id-resolver';
import { DEFAULT_BRANDING, parseTenantBranding, TENANT_BRANDING_KEY, type TenantBranding } from './tenant-branding';

/** Marca del tenant (`Policy[tenant, 'tenant.branding']`) para el portal del firmante y los correos. */
@Injectable()
export class TenantBrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantIds: TenantIdResolver,
  ) {}

  /** Nunca falla: sin tenant, sin política o con un valor que ya no valide, devuelve la marca de Prestige. */
  async get(tenant: string | null | undefined): Promise<TenantBranding> {
    try {
      const id = await this.tenantIds.toId(tenant);
      if (!id) return { ...DEFAULT_BRANDING };
      const row = await this.prisma.policy.findUnique({ where: { tenantId_key: { tenantId: id, key: TENANT_BRANDING_KEY } } });
      if (!row) return { ...DEFAULT_BRANDING };
      return { ...parseTenantBranding(row.value), source: 'tenant' };
    } catch {
      return { ...DEFAULT_BRANDING };
    }
  }
}
