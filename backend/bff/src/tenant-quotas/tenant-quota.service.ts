import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TenantIdResolver } from '../prisma/tenant-id-resolver';
import { monthStartUtc, parseTenantQuotas, TENANT_QUOTAS_KEY, type TenantQuotas } from './tenant-quotas';

export interface TenantUsage {
  members: number;
  signatureRequestsThisMonth: number;
  storageBytes: number;
}

type Rubro = 'members' | 'signatureRequests' | 'storage';

/** 429 con un código estable: la web lo muestra como «se alcanzó el límite de tu plan». */
export class QuotaExceededException extends HttpException {
  constructor(rubro: Rubro, limit: number, used: number, message: string) {
    super({ error: 'QUOTA_EXCEEDED', quota: rubro, limit, used, message }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/**
 * Cuotas por tenant (`Policy[tenant, 'tenant.quotas']`). Se revisan ANTES de crear: miembros activos, solicitudes de
 * firma del mes y bytes guardados. No hay reserva atómica: dos altas simultáneas en el último hueco pueden pasar ambas
 * (el exceso máximo es el número de peticiones concurrentes); el siguiente intento ya se rechaza.
 */
@Injectable()
export class TenantQuotaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantIds: TenantIdResolver,
  ) {}

  /** Cuotas vigentes del tenant (slug o uuid). Sin tenant o sin política: sin límites. */
  async limits(tenant: string): Promise<TenantQuotas> {
    const id = await this.tenantIds.toId(tenant);
    if (!id) return {};
    const row = await this.prisma.policy.findUnique({ where: { tenantId_key: { tenantId: id, key: TENANT_QUOTAS_KEY } } });
    return parseTenantQuotas(row?.value ?? null);
  }

  /** Uso actual. `slug` es el tenant de los datos de negocio; las membresías se cuentan por el uuid. */
  async usage(tenant: string, now = new Date()): Promise<TenantUsage & { tenant: string }> {
    const id = await this.tenantIds.toId(tenant);
    const slug = id ? ((await this.prisma.tenant.findUnique({ where: { id }, select: { slug: true } }))?.slug ?? tenant) : tenant;
    const [members, signatureRequestsThisMonth, storage] = await Promise.all([
      id ? this.prisma.tenantMembership.count({ where: { tenantId: id, active: true } }) : Promise.resolve(0),
      this.prisma.signatureRequest.count({ where: { tenantId: slug, createdAt: { gte: monthStartUtc(now) } } }),
      this.prisma.document.aggregate({ where: { tenantId: slug }, _sum: { sizeBytes: true } }),
    ]);
    return { tenant: slug, members, signatureRequestsThisMonth, storageBytes: storage._sum.sizeBytes ?? 0 };
  }

  async summary(tenant: string) {
    const [limits, usage] = await Promise.all([this.limits(tenant), this.usage(tenant)]);
    return { limits, usage };
  }

  async assertCanCreateSignatureRequest(tenant: string): Promise<void> {
    const { maxSignatureRequestsPerMonth: limit } = await this.limits(tenant);
    if (limit === undefined) return;
    const { signatureRequestsThisMonth: used } = await this.usage(tenant);
    if (used >= limit) {
      throw new QuotaExceededException('signatureRequests', limit, used, `Se alcanzó el límite de ${limit} solicitudes de firma este mes`);
    }
  }

  async assertCanStore(tenant: string, bytes: number): Promise<void> {
    const { maxStorageBytes: limit } = await this.limits(tenant);
    if (limit === undefined) return;
    const { storageBytes: used } = await this.usage(tenant);
    if (used + bytes > limit) {
      throw new QuotaExceededException('storage', limit, used, 'El archivo excede el espacio de almacenamiento del plan');
    }
  }

  /** Solo cuenta si la membresía queda activa y antes no lo estaba (reactivar o dar de alta). */
  async assertCanAddMember(tenant: string, userId: string, willBeActive: boolean): Promise<void> {
    if (!willBeActive) return;
    const { maxMembers: limit } = await this.limits(tenant);
    if (limit === undefined) return;
    const id = await this.tenantIds.toId(tenant);
    if (!id) return;
    const existing = await this.prisma.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId: id, userId } } });
    if (existing?.active) return;
    const { members: used } = await this.usage(tenant);
    if (used >= limit) {
      throw new QuotaExceededException('members', limit, used, `Se alcanzó el límite de ${limit} usuarios activos`);
    }
  }
}
