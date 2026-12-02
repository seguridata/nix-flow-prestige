import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { withTenant } from './rls';

/**
 * Corre el manejador de cada petición autenticada con el tenant que dejó `TenantContextGuard` (`user.tenantId`, el slug).
 * RLS lo usa para el SQL crudo y las filas hijas sin `tenantId`. Las rutas públicas no pasan por aquí: fijan el tenant
 * de su enlace (ver `PublicSignController.inLinkTenant`).
 */
@Injectable()
export class RlsTenantInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const tenant = (context.switchToHttp().getRequest()?.user as { tenantId?: string } | undefined)?.tenantId;
    if (!tenant) return next.handle();
    // El manejador se ejecuta al suscribirse: la suscripción tiene que ocurrir DENTRO del contexto del tenant.
    return new Observable((subscriber) => withTenant(tenant, () => next.handle().subscribe(subscriber)));
  }
}
