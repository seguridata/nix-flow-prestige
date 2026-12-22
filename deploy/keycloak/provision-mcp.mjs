// Crea o repara el cliente OAuth del MCP de Prestige en Keycloak. Repetible: cada corrida deja el mismo resultado.
//   node deploy/keycloak/provision-mcp.mjs                      # muestra el plan, sin conectarse ni cambiar nada
//   node deploy/keycloak/provision-mcp.mjs --sandbox --apply    # Keycloak local (loopback)
//   deploy/server/provision-mcp.sh --apply                      # servidor: corre este mismo archivo con --server
// `--check-user=<usuario>` pide a Keycloak un token de EJEMPLO de esa persona y dice si el MCP lo aceptaría.
// La contraseña de administración llega por KEYCLOAK_ADMIN_PASSWORD; nunca se imprime ni se guarda.
import { pathToFileURL } from 'node:url';

const CLIENT_ID = 'prestige-mcp-client';
const SCOPE = 'prestige:read';
const BUSINESS_ROLES = ['admin', 'sender', 'signer', 'platform_admin'];
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** Nombre del contenedor de Keycloak en la red interna de Docker (deploy/server/docker-compose.yml). */
const SERVER_KEYCLOAK_HOST = 'prestige-keycloak';

/**
 * Callbacks de los clientes MCP admitidos (https://claude.com/docs/connectors/building/authentication):
 * - Claude web, escritorio y móvil: una dirección fija; Anthropic avisa que podría pasar a claude.com.
 * - Claude Code: loopback en un puerto efímero. Sin puerto registrado, Keycloak acepta cualquiera (RFC 8252, 7.3).
 */
export const DEFAULT_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'http://localhost/callback',
  'http://127.0.0.1/callback',
];

// `basic` aporta el claim `sub` (Keycloak 25+): sin él el BFF rechaza el token. Claude pide `offline_access` siempre que
// Keycloak lo anuncia; si el cliente no lo admite, el inicio de sesión termina en `invalid_scope`.
const DEFAULT_SCOPES = ['basic', 'roles', 'profile'];
const OPTIONAL_SCOPES = [SCOPE, 'offline_access'];

function resourceUrl(env) {
  return env.MCP_RESOURCE_URL || 'http://localhost:3000/mcp';
}

export function mcpClientConfig(env) {
  const resource = new URL(resourceUrl(env));
  if (resource.pathname !== '/mcp' || resource.search || resource.hash || resource.username || resource.password) throw new Error('MCP_RESOURCE_URL inválido');
  const redirects = env.MCP_REDIRECT_URIS ? env.MCP_REDIRECT_URIS.split(',').map(x => x.trim()).filter(Boolean) : DEFAULT_REDIRECTS;
  for (const raw of [resource.href, ...redirects]) {
    const u = new URL(raw);
    if (raw.includes('*') || u.username || u.password || u.hash || (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.includes(u.hostname)))) throw new Error('URLs exactas HTTPS (o loopback local) requeridas');
  }
  return {
    clientId: CLIENT_ID, name: 'Prestige MCP', protocol: 'openid-connect', enabled: true,
    publicClient: true, standardFlowEnabled: true, implicitFlowEnabled: false,
    directAccessGrantsEnabled: false, serviceAccountsEnabled: false, consentRequired: true,
    fullScopeAllowed: false, redirectUris: redirects, webOrigins: [...new Set(redirects.map(x => new URL(x).origin))],
    // 15 minutos, como el resto del realm: Claude renueva hasta 5 minutos antes de caducar.
    attributes: { 'pkce.code.challenge.method': 'S256', 'oauth2.device.authorization.grant.enabled': 'false', 'backchannel.logout.session.required': 'true', 'access.token.lifespan': '900' },
    defaultClientScopes: DEFAULT_SCOPES, optionalClientScopes: OPTIONAL_SCOPES,
  };
}

const TENANT_MAPPER = { name: 'tenant', protocol: 'openid-connect', protocolMapper: 'oidc-usermodel-attribute-mapper', consentRequired: false, config: { 'user.attribute': 'tenant', 'claim.name': 'tenant', 'jsonType.label': 'String', 'access.token.claim': 'true', 'id.token.claim': 'false', 'userinfo.token.claim': 'false' } };

function scopeConfig() {
  return {
    name: SCOPE, description: 'Consultar procesos, formatos y mis solicitudes de Prestige', protocol: 'openid-connect',
    attributes: { 'include.in.token.scope': 'true', 'display.on.consent.screen': 'true', 'consent.screen.text': 'Consultar procesos, formatos y mis solicitudes (solo lectura)' },
  };
}

function audienceMapper(env) {
  return { name: 'prestige-mcp-resource-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', consentRequired: false, config: { 'included.custom.audience': env.MCP_AUDIENCE || resourceUrl(env), 'access.token.claim': 'true', 'id.token.claim': 'false' } };
}

/** Solo loopback (--sandbox) o el contenedor de Keycloak por la red interna de Docker (--server). */
function keycloakBase(env, args) {
  const server = args.includes('--server');
  if (server === args.includes('--sandbox')) throw new Error('Indica --sandbox (Keycloak local) o --server (servidor), uno de los dos');
  const base = new URL(env.KEYCLOAK_URL || (server ? `http://${SERVER_KEYCLOAK_HOST}:8080` : 'http://localhost:8081'));
  const hosts = server ? [SERVER_KEYCLOAK_HOST] : LOOPBACK;
  if (!hosts.includes(base.hostname) || base.username || base.password) throw new Error(`Keycloak no permitido en este modo: ${base.hostname}`);
  if (server && new URL(resourceUrl(env)).protocol !== 'https:') throw new Error('En el servidor MCP_RESOURCE_URL debe ser la URL pública HTTPS');
  return base.origin;
}

async function adminToken(base, env, request) {
  const login = scope => request(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username: env.KEYCLOAK_ADMIN_USER || 'admin', password: env.KEYCLOAK_ADMIN_PASSWORD, ...(scope ? { scope } : {}) }) });
  // Keycloak 26.8 separa la API de administración en el scope `kc-admin-api`; un realm sin él responde 400.
  let auth = await login('kc-admin-api');
  if (auth.status === 400) auth = await login();
  if (!auth.ok) throw new Error(`Keycloak admin HTTP ${auth.status}`);
  return (await auth.json()).access_token;
}

/** Deja en el cliente exactamente los scopes indicados (el PUT del cliente los ignora: van por su propio recurso). */
async function syncClientScopes(api, id, scopeIds) {
  const kinds = { default: DEFAULT_SCOPES, optional: OPTIONAL_SCOPES };
  for (const [kind, wanted] of Object.entries(kinds)) {
    for (const current of await api(`/clients/${id}/${kind}-client-scopes`)) {
      if (!wanted.includes(current.name)) await api(`/clients/${id}/${kind}-client-scopes/${current.id}`, 'DELETE');
    }
  }
  for (const [kind, wanted] of Object.entries(kinds)) {
    for (const name of wanted) await api(`/clients/${id}/${kind}-client-scopes/${scopeIds.get(name)}`, 'PUT');
  }
}

async function upsertMapper(api, owner, mapper) {
  const existing = (await api(`${owner}/protocol-mappers/models`)).find(m => m.name === mapper.name);
  await api(`${owner}/protocol-mappers/models${existing ? `/${existing.id}` : ''}`, existing ? 'PUT' : 'POST', { ...mapper, ...(existing ? { id: existing.id } : {}) });
}

/** Qué le falta al token de una persona para que el MCP lo acepte. Vacío = correcto. */
export function tokenProblems(payload, audience) {
  const problems = [];
  if (!payload.sub) problems.push('sin claim sub');
  if (![payload.aud].flat().includes(audience)) problems.push('audiencia distinta de la URL del MCP');
  if (!String(payload.scope ?? '').split(' ').includes(SCOPE)) problems.push(`sin scope ${SCOPE}`);
  if (!payload.tenant) problems.push('la persona no tiene el atributo tenant');
  if (!(payload.realm_access?.roles ?? []).some(r => BUSINESS_ROLES.includes(r))) problems.push('la persona no tiene un rol de Prestige');
  return problems;
}

async function checkUser(api, id, username, audience) {
  const user = (await api(`/users?exact=true&username=${encodeURIComponent(username)}`))[0];
  if (!user) return { usuario: username, listo: false, falta: ['no existe en Keycloak'] };
  const payload = await api(`/clients/${id}/evaluate-scopes/generate-example-access-token?userId=${user.id}&scope=${encodeURIComponent(`openid ${SCOPE}`)}`);
  const problems = tokenProblems(payload, audience);
  // Lo trae el rol por defecto del realm; una cuenta importada sin él no puede canjear el código que pide Claude.
  const roles = await api(`/users/${user.id}/role-mappings/realm/composite`);
  if (!roles.some(r => r.name === 'offline_access')) problems.push('la cuenta no tiene el rol offline_access de Keycloak');
  if (!user.enabled) problems.push('la cuenta está deshabilitada');
  return { usuario: username, listo: problems.length === 0, falta: problems };
}

export async function provisionMcp(env, args, request = fetch) {
  const config = mcpClientConfig(env);
  const audience = env.MCP_AUDIENCE || resourceUrl(env);
  const summary = { clientId: config.clientId, resource: resourceUrl(env), redirectUris: config.redirectUris };
  if (!args.includes('--apply')) return { dryRun: true, ...summary };
  const base = keycloakBase(env, args);
  if (!env.KEYCLOAK_ADMIN_PASSWORD) throw new Error('KEYCLOAK_ADMIN_PASSWORD requerida');
  const token = await adminToken(base, env, request);
  const api = async (path, method = 'GET', body) => {
    const response = await request(`${base}/admin/realms/prestige${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(`Keycloak HTTP ${response.status}: ${method} ${path.split('?')[0]}`);
    const text = await response.text(); return text ? JSON.parse(text) : undefined;
  };
  const findClient = async () => (await api(`/clients?clientId=${CLIENT_ID}`)).find(c => c.clientId === CLIENT_ID);

  // Se comprueba todo lo que debe existir antes del primer cambio.
  const scopes = await api('/client-scopes');
  const missing = [...DEFAULT_SCOPES, ...OPTIONAL_SCOPES].filter(name => name !== SCOPE && !scopes.some(s => s.name === name));
  if (missing.length) throw new Error(`Al realm le faltan los scopes de Keycloak: ${missing.join(', ')}`);

  const scope = scopes.find(s => s.name === SCOPE);
  await api(scope ? `/client-scopes/${scope.id}` : '/client-scopes', scope ? 'PUT' : 'POST', { ...scope, ...scopeConfig() });
  const scopeIds = new Map((await api('/client-scopes')).map(s => [s.name, s.id]));
  await upsertMapper(api, `/client-scopes/${scopeIds.get(SCOPE)}`, audienceMapper(env));

  const previous = await findClient();
  await api(previous ? `/clients/${previous.id}` : '/clients', previous ? 'PUT' : 'POST', { ...config, ...(previous ? { id: previous.id } : {}) });
  const { id } = await findClient();
  await upsertMapper(api, `/clients/${id}`, TENANT_MAPPER);
  await syncClientScopes(api, id, scopeIds);
  // Con fullScopeAllowed=false el token solo lleva los roles de negocio que se permiten aquí.
  const roles = (await api('/roles')).filter(r => BUSINESS_ROLES.includes(r.name));
  await api(`/clients/${id}/scope-mappings/realm`, 'POST', roles);

  const users = args.filter(a => a.startsWith('--check-user=')).map(a => a.slice('--check-user='.length)).filter(Boolean);
  const checks = [];
  for (const username of users) checks.push(await checkUser(api, id, username, audience));
  return { provisioned: true, created: !previous, ...summary, pkce: 'S256', passwordGrant: false, consentRequired: true, ...(checks.length ? { checks } : {}) };
}

// `-` = el archivo llega por stdin (`node --input-type=module - …`), como lo corre deploy/server/provision-mcp.sh.
if (process.argv[1] === '-' || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  provisionMcp(process.env, process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result, null, 2));
    if (result.checks?.some(c => !c.listo)) process.exitCode = 2;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
