import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { RlsTenantInterceptor } from './rls-tenant.interceptor';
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
