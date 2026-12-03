import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { Reflector } from '@nestjs/core';
import { RLS_SYSTEM_KEY, RlsTenantInterceptor } from './rls-tenant.interceptor';
import { inSystemContext } from './tenant-guard';
import { currentTenant } from './rls';

const ctx = (user?: { tenantId?: string }) => ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as never;

describe('RlsTenantInterceptor', () => {
  it('el manejador ve el tenant del usuario autenticado, también tras un await', async () => {
    const seen: (string | undefined)[] = [];
    const next = { handle: () => of(null).pipe() } as never;
    const handler = {
      handle: () =>
        new (class {
          subscribe(sub: { next: (v: unknown) => void; complete: () => void }) {
            void (async () => {
              seen.push(currentTenant());
              await Promise.resolve();
              seen.push(currentTenant());
              sub.next('ok');
              sub.complete();
            })();
          }
        })(),
    } as never;
    void next;
    const out = new RlsTenantInterceptor().intercept(ctx({ tenantId: 'a' }), handler);
    await expect(lastValueFrom(out as never)).resolves.toBe('ok');
    expect(seen).toEqual(['a', 'a']);
    expect(currentTenant()).toBeUndefined();
  });

  it('sin usuario no fija tenant', async () => {
    const handler = { handle: () => of('x') } as never;
    const out = new RlsTenantInterceptor().intercept(ctx(), handler);
    await expect(lastValueFrom(out as never)).resolves.toBe('x');
  });
});

describe('RlsTenantInterceptor — rutas de sistema', () => {
  const handler = { handle: () => ({ subscribe: (sub: { next: (v: unknown) => void; complete: () => void }) => { sub.next(inSystemContext()); sub.complete(); } }) } as never;
  const ctxWith = (user: unknown, meta: Record<string, string>) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => 'h',
      getClass: () => 'c',
    }) as never;
  const reflectorWith = (meta: Record<string, string>) => ({ getAllAndOverride: (key: string) => meta[key] }) as unknown as Reflector;

  it('@RlsSystem corre como sistema para cualquier usuario', async () => {
    const i = new RlsTenantInterceptor(reflectorWith({ [RLS_SYSTEM_KEY]: 'motivo' }));
    await expect(lastValueFrom(i.intercept(ctxWith({ tenantId: 'a', roles: ['admin'] }, {}), handler) as never)).resolves.toBe(true);
  });

  it('@RlsSystemForPlatformAdmin solo aplica al usuario con rol platform_admin', async () => {
    const i = new RlsTenantInterceptor(reflectorWith({ 'rls:system-platform-admin': 'motivo' }));
    await expect(lastValueFrom(i.intercept(ctxWith({ tenantId: 'a', roles: ['platform_admin'] }, {}), handler) as never)).resolves.toBe(true);
    await expect(lastValueFrom(i.intercept(ctxWith({ tenantId: 'a', roles: ['admin'] }, {}), handler) as never)).resolves.toBe(false);
  });
});
