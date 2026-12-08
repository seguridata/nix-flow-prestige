import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { withTenant } from './rls';
import { withSystem } from './tenant-guard';

export const RLS_SYSTEM_KEY = 'rls:system';
export const RLS_PLATFORM_ADMIN_KEY = 'rls:system-platform-admin';
/** Las rutas de este controlador/handler operan como SISTEMA (sobre cualquier tenant). Exige un motivo. */
export const RlsSystem = (reason: string) => SetMetadata(RLS_SYSTEM_KEY, reason);
/**
 * Como `RlsSystem`, pero SOLO si el usuario tiene el rol `platform_admin` (operador de plataforma, que administra otros
 * tenants). Los demás usuarios del mismo controlador siguen acotados a su tenant.
 */
export const RlsSystemForPlatformAdmin = (reason: string) => SetMetadata(RLS_PLATFORM_ADMIN_KEY, reason);

/**
 * Corre el manejador de cada petición autenticada con el tenant que dejó `TenantContextGuard` (`user.tenantId`, el slug),
 * o como sistema si la ruta lo declara. RLS usa el contexto para el SQL crudo y las filas hijas sin `tenantId`.
 * Las rutas públicas no pasan por aquí: fijan el tenant de su enlace (ver `SignatureRequestsService`).
 */
@Injectable()
export class RlsTenantInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector = new Reflector()) {}

  private meta(key: string, context: ExecutionContext): string | undefined {
    const targets = [context.getHandler?.(), context.getClass?.()].filter(Boolean);
    return this.reflector.getAllAndOverride<string | undefined>(key, targets as never);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.switchToHttp().getRequest()?.user as { tenantId?: string; tenantUuid?: string; roles?: string[] } | undefined;
    const always = this.meta(RLS_SYSTEM_KEY, context);
    const forPlatformAdmin = user?.roles?.includes('platform_admin') ? this.meta(RLS_PLATFORM_ADMIN_KEY, context) : undefined;
    const reason = always ?? forPlatformAdmin;
    // El manejador se ejecuta al suscribirse: la suscripción tiene que ocurrir DENTRO del contexto.
    if (reason) return new Observable((subscriber) => withSystem(reason, () => next.handle().subscribe(subscriber)));
    const tenant = user?.tenantId;
    if (!tenant) return next.handle();
    return new Observable((subscriber) => withTenant(tenant, () => next.handle().subscribe(subscriber), user?.tenantUuid));
  }
}
