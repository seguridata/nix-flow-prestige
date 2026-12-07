import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SshKeysService } from './ssh-keys.service';
import { memoryTable } from '../testing/memory-table';

const fixtures = JSON.parse(readFileSync(join(__dirname, 'sshsig.fixtures.json'), 'utf8')) as {
  keys: Record<string, { publicKey: string }>;
};
const ANA = { tenantId: 't1', actorId: 'ana' };

function setup() {
  const table = memoryTable();
  const collab = { audit: vi.fn(async () => ({})) };
  return { svc: new SshKeysService({ sshPublicKey: table } as never, collab as never), table, collab };
}

describe('SshKeysService', () => {
  it('registra una llave con su huella SHA256 y la reconoce solo para su dueño y tenant', async () => {
    const s = setup();
    const row = await s.svc.add(ANA, { label: 'Laptop', publicKey: fixtures.keys.ed25519.publicKey });
    expect(row.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(row.algorithm).toBe('ssh-ed25519');
    await expect(s.svc.isRegistered('t1', 'ana', row.fingerprint)).resolves.toBe(true);
    await expect(s.svc.isRegistered('t1', 'juan', row.fingerprint)).resolves.toBe(false);
    await expect(s.svc.isRegistered('t2', 'ana', row.fingerprint)).resolves.toBe(false);
    expect(await s.svc.list(ANA)).toHaveLength(1);
  });

  it('rechaza texto que no es llave pública y quita solo las propias', async () => {
    const s = setup();
    await expect(s.svc.add(ANA, { label: 'x', publicKey: 'no es una llave' })).rejects.toMatchObject({ status: 400 });
    const row = await s.svc.add(ANA, { label: '', publicKey: fixtures.keys.rsab3072.publicKey });
    await expect(s.svc.remove({ tenantId: 't1', actorId: 'juan' }, row.id)).rejects.toMatchObject({ status: 404 });
    await expect(s.svc.remove(ANA, row.id)).resolves.toEqual({ ok: true });
  });

  it('tope de 10 llaves por usuario', async () => {
    const s = setup();
    for (let i = 0; i < 10; i++) s.table.rows.push({ tenantId: 't1', userId: 'ana', fingerprint: `f${i}` });
    await expect(s.svc.add(ANA, { label: 'x', publicKey: fixtures.keys.ed25519.publicKey })).rejects.toMatchObject({ status: 409 });
  });
});
