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
