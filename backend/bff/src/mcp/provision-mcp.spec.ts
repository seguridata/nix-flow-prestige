import { describe, expect, it } from 'vitest';
// Script de despliegue (ESM sin tipos): se prueba aquí para que el CI lo cubra.
// @ts-expect-error módulo .mjs sin declaraciones
import { mcpClientConfig, provisionMcp, tokenProblems } from '../../../../deploy/keycloak/provision-mcp.mjs';

const env = { KEYCLOAK_ADMIN_PASSWORD: 'x', MCP_RESOURCE_URL: 'https://api.example.com/mcp' };
type Scope = { id: string; name: string };

/** Keycloak mínimo en memoria: lo justo para ver qué deja el script. */
function fakeKeycloak() {
  const scopes: Scope[] = ['basic', 'roles', 'profile', 'offline_access', 'email'].map((name) => ({ id: `s-${name}`, name }));
  const state = { hosts: new Set<string>(), client: undefined as Record<string, unknown> | undefined, default: [] as string[], optional: ['email'], scopes };
  const json = (body: unknown, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status });
  const request = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    state.hosts.add(url.host);
    const method = init.method ?? 'GET';
    const path = url.pathname.replace('/admin/realms/prestige', '');
    if (path.endsWith('/token')) return json({ access_token: 't' });
    if (path === '/client-scopes') {
      if (method === 'POST') scopes.push({ id: 's-read', name: 'prestige:read' });
      return method === 'POST' ? json(undefined, 201) : json(scopes);
    }
    if (path === '/clients') {
      if (method === 'POST') { state.client = JSON.parse(String(init.body)); return json(undefined, 201); }
      return json(state.client ? [{ ...state.client, id: 'c1' }] : []);
    }
    const link = /^\/clients\/c1\/(default|optional)-client-scopes(?:\/(.+))?$/.exec(path);
    if (link) {
      const kind = link[1] as 'default' | 'optional';
      if (!link[2]) return json(state[kind].map((name) => scopes.find((s) => s.name === name)));
      const name = scopes.find((s) => s.id === link[2])!.name;
      state[kind] = method === 'DELETE' ? state[kind].filter((n) => n !== name) : [...new Set([...state[kind], name])];
      return new Response(null, { status: 204 });
    }
    return json([]);
  };
  return { state, request };
}

describe('aprovisionamiento del cliente OAuth del MCP', () => {
  it('registra los callbacks de Claude y rechaza comodines y HTTP fuera de loopback', () => {
    const config = mcpClientConfig(env);
    expect(config.redirectUris).toContain('https://claude.ai/api/mcp/auth_callback');
    // Sin puerto: Keycloak acepta el puerto efímero de Claude Code.
    expect(config.redirectUris).toContain('http://localhost/callback');
    expect(config).toMatchObject({ publicClient: true, consentRequired: true, fullScopeAllowed: false, directAccessGrantsEnabled: false });
    expect(() => mcpClientConfig({ ...env, MCP_REDIRECT_URIS: 'https://x.example/*' })).toThrow();
    expect(() => mcpClientConfig({ ...env, MCP_REDIRECT_URIS: 'http://x.example/cb' })).toThrow();
  });

  it('deja `sub` y offline_access disponibles, quita scopes ajenos y es repetible', async () => {
    const { state, request } = fakeKeycloak();
    const first = await provisionMcp(env, ['--server', '--apply'], request);
    expect(first).toMatchObject({ provisioned: true, created: true });
    expect(await provisionMcp(env, ['--server', '--apply'], request)).toMatchObject({ created: false });
    expect([...state.default].sort()).toEqual(['basic', 'profile', 'roles']);
    expect([...state.optional].sort()).toEqual(['offline_access', 'prestige:read']);
    expect([...state.hosts]).toEqual(['prestige-keycloak:8080']);
  });

  it('solo aplica en los destinos previstos', async () => {
    const { state, request } = fakeKeycloak();
    const run = (args: string[], extra = {}) => provisionMcp({ ...env, ...extra }, args, request);
    await expect(run(['--apply'])).rejects.toThrow(/--sandbox/);
    await expect(run(['--apply', '--sandbox', '--server'])).rejects.toThrow(/--sandbox/);
    await expect(run(['--apply', '--sandbox'], { KEYCLOAK_URL: 'https://auth.example.com' })).rejects.toThrow(/no permitido/);
    await expect(run(['--apply', '--server'], { KEYCLOAK_URL: 'https://auth.example.com' })).rejects.toThrow(/no permitido/);
    await expect(run(['--apply', '--server'], { MCP_RESOURCE_URL: 'http://localhost:3000/mcp' })).rejects.toThrow(/HTTPS/);
    expect(await run([])).toMatchObject({ dryRun: true });
    expect(state.hosts.size).toBe(0);
  });

  it('explica qué le falta al token de una persona', () => {
    const ok = { sub: 's', aud: ['account', 'r'], scope: 'profile prestige:read', tenant: 't', realm_access: { roles: ['signer'] } };
    expect(tokenProblems(ok, 'r')).toEqual([]);
    expect(tokenProblems({ aud: 'web' }, 'r')).toHaveLength(5);
  });
});
