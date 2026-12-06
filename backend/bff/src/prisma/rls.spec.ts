import { describe, expect, it } from 'vitest';
import { tenantFromArgs } from './rls';

describe('tenantFromArgs', () => {
  it('lee el tenant del where directo, con equals, en AND y en una unique compuesta', () => {
    expect(tenantFromArgs({ where: { tenantId: 'a' } })).toBe('a');
    expect(tenantFromArgs({ where: { tenantId: { equals: 'a' } } })).toBe('a');
    expect(tenantFromArgs({ where: { AND: [{ id: '1' }, { tenantId: 'a' }] } })).toBe('a');
    expect(tenantFromArgs({ where: { signatureRequestId_signerId: { signatureRequestId: 's', signerId: 'm' }, tenantId: 'a' } })).toBe('a');
    expect(tenantFromArgs({ where: { tenantId_slug: { tenantId: 'a', slug: 'x' } } })).toBe('a');
  });

  it('lee el tenant de los datos de un alta, de varios y del create de un upsert', () => {
    expect(tenantFromArgs({ data: { tenantId: 'a' } })).toBe('a');
    expect(tenantFromArgs({ data: [{ tenantId: 'a' }, { tenantId: 'a' }] })).toBe('a');
    expect(tenantFromArgs({ where: { id: '1' }, create: { tenantId: 'a' }, update: {} })).toBe('a');
  });

  it('sin tenant en los argumentos devuelve undefined', () => {
    expect(tenantFromArgs({ where: { id: '1' } })).toBeUndefined();
    expect(tenantFromArgs(undefined)).toBeUndefined();
  });

  it('si los argumentos tocan más de un tenant, lanza', () => {
    expect(() => tenantFromArgs({ where: { OR: [{ tenantId: 'a' }, { tenantId: 'b' }] } })).toThrow(/más de un tenant/);
    expect(() => tenantFromArgs({ data: [{ tenantId: 'a' }, { tenantId: 'b' }] })).toThrow(/más de un tenant/);
  });
});

import { PLATFORM_TENANT, platformAwareTenant } from './rls';

describe('platformAwareTenant (catálogo de procesos con filas de la plataforma)', () => {
  it('«mi tenant o platform» es una lectura del tenant propio', () => {
    expect(platformAwareTenant(new Set(['a', PLATFORM_TENANT]), 'a')).toBe('a');
    expect(platformAwareTenant(new Set(['a', PLATFORM_TENANT]), undefined)).toBe('a');
  });

  it('solo platform: con petición se usa el tenant de la petición (lee lo compartido, no escribe); sin petición, platform', () => {
    expect(platformAwareTenant(new Set([PLATFORM_TENANT]), 'a')).toBe('a');
    expect(platformAwareTenant(new Set([PLATFORM_TENANT]), undefined)).toBe(PLATFORM_TENANT);
  });

  it('sin tenants no fija nada, y dos tenants distintos de platform se rechazan', () => {
    expect(platformAwareTenant(new Set(), 'a')).toBeUndefined();
    expect(() => platformAwareTenant(new Set(['a', 'b', PLATFORM_TENANT]), 'a')).toThrow(/más de un tenant/);
  });
});
