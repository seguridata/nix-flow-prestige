import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nom151Proof } from '../multilateral/nom151';
import { startLocalTsa } from '../tsa/local-tsa.fixture';
import { nom151ConfigFromEnv, requestNom151Constancia } from './nom151-constancia';

const NOM_POLICY = '2.16.484.101.10.316.2.1';
let tsa: Awaited<ReturnType<typeof startLocalTsa>>;

beforeAll(async () => {
  tsa = await startLocalTsa();
});
afterAll(async () => {
  await tsa?.close();
});

const hashOf = (label: string) => createHash('sha256').update(`${label}-${Date.now()}`).digest();

describe('Constancia NOM-151 para cualquier método', () => {
  it('está apagada sin NOM151_URL', () => {
    expect(nom151ConfigFromEnv({})).toBeNull();
    expect(nom151ConfigFromEnv({ NOM151_URL: '  ' })).toBeNull();
    expect(nom151ConfigFromEnv({ NOM151_URL: 'https://nom151.example/tsr', NOM151_TIMEOUT_MS: 'x' })).toMatchObject({
      url: 'https://nom151.example/tsr',
      timeoutMs: 15_000,
    });
  });

  it('obtiene una constancia con política 2.16.484 que verifica igual que la de la firma avanzada', async () => {
    const hash = hashOf('doc');
    const proof = await requestNom151Constancia(hash, { url: tsa.url, policyOid: NOM_POLICY, timeoutMs: 10_000 });
    expect(proof.kind).toBe('NOM151_CONSTANCIA');
    expect(proof.data).toMatchObject({
      provider: 'seguridata-nom151',
      policy: NOM_POLICY,
      sealedSha256: hash.toString('hex'),
      signatureVerified: true,
    });
    expect(proof.data).not.toHaveProperty('multilateralProcessId');
    // La misma verificación que hace el manifiesto al reverificar ceremonias.
    const again = nom151Proof(Buffer.from(String(proof.data.constancia), 'base64'), hash, '');
    expect('proof' in again).toBe(true);
    // Y no sirve para otro documento.
    expect('rejected' in nom151Proof(Buffer.from(String(proof.data.constancia), 'base64'), hashOf('otro'), '')).toBe(true);
  }, 20_000);

  it('rechaza una respuesta que no es constancia NOM-151 (política fuera de 2.16.484)', async () => {
    await expect(requestNom151Constancia(hashOf('sin-politica'), { url: tsa.url, timeoutMs: 10_000 })).rejects.toThrow(/Política inesperada/);
  }, 20_000);

  it('manda autenticación básica y reporta el código HTTP del servicio', async () => {
    const fetchMock = vi.fn(async () => new Response('no', { status: 401 }));
    await expect(
      requestNom151Constancia(hashOf('auth'), { url: 'https://nom151.example/tsr', username: 'prestige', password: 'x', timeoutMs: 1000 }, fetchMock as unknown as typeof fetch),
    ).rejects.toThrow(/respondió 401/);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('prestige:x').toString('base64')}`);
  });

  it('rechaza una constancia de otra petición (nonce distinto)', async () => {
    const hash = hashOf('replay');
    // Respuesta real pero a una petición anterior: mismo documento, otro nonce.
    const first = await requestNom151Constancia(hash, { url: tsa.url, policyOid: NOM_POLICY, timeoutMs: 10_000 });
    const replay = Buffer.from(String(first.data.constancia), 'base64');
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(replay), { status: 200 }));
    await expect(
      requestNom151Constancia(hash, { url: 'https://nom151.example/tsr', policyOid: NOM_POLICY, timeoutMs: 1000 }, fetchMock as unknown as typeof fetch),
    ).rejects.toThrow(/nonce distinto/);
  }, 20_000);
});
