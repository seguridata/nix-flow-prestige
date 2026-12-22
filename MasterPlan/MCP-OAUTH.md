> **Fuente de la verdad (17 oct 2026):** la [página de Notion de Prestige](https://app.notion.com/p/3fac115acdaa812884a9de319b704baa) manda sobre estado, pendientes y decisiones. El [espejo en el repo](ESTADO-Y-PENDIENTES.md) lo replica; los documentos históricos y las especificaciones técnicas conservan su alcance.

# Prestige MCP con OAuth

Prestige expone un servidor MCP **Streamable HTTP** en `/mcp`, usando el SDK oficial `@modelcontextprotocol/sdk` 1.32.1. Es de solo lectura. Keycloak mantiene el login, consentimiento, sesiones y renovación de tokens; Prestige verifica firma JWKS, issuer, caducidad, audiencia del recurso, scope `prestige:read`, rol y membresía activa. Los tokens web normales no dan acceso a MCP, y los del MCP se rechazan en el resto de la API (`assertAudience`): el permiso de lectura no sirve para enviar, firmar ni administrar. No se aceptan credenciales en query strings, ni se reenvían tokens a servicios externos.

## Configuración

Variables BFF (reiniciar el proceso al cambiarlas):

```dotenv
MCP_RESOURCE_URL=http://localhost:3000/mcp
MCP_ENABLED=true
MCP_AUDIENCE=http://localhost:3000/mcp
KEYCLOAK_ISSUER=http://localhost:8081/realms/prestige
# Opcional: orígenes de clientes MCP que llaman desde un navegador (MCP Inspector). Claude no lo necesita.
MCP_ALLOWED_ORIGINS=http://localhost:6274
```

En producción son obligatorias URLs HTTPS. Sin `MCP_RESOURCE_URL` explícita el MCP queda desactivado en producción; `MCP_ENABLED=false` también lo desactiva en cualquier entorno. En ese estado `/mcp` y metadata devuelven 503 y `/mcp/info` informa `enabled:false` con motivo. Habilitarlo explícitamente con configuración incompleta/insegura impide el arranque con un error de configuración. Configurar la URL pública exacta, sin query o fragmento. Prestige no deriva metadatos de Host o X-Forwarded-Host. El proxy debe admitir POST `/mcp` y los dos GET de metadatos (`/.well-known/oauth-protected-resource` y `/.well-known/oauth-protected-resource/mcp`). El transporte es stateless con respuestas JSON; GET/DELETE autenticados devuelven 405 al no ofrecer sesiones/SSE persistente.

## Provisionamiento Keycloak

El mismo programa, `deploy/keycloak/provision-mcp.mjs`, sirve para local y servidor. Sin `--apply` solo muestra el plan. Es repetible y también repara un cliente creado con una versión anterior.

Local, desde la raíz, con `KEYCLOAK_ADMIN_PASSWORD` transitoria en el entorno (nunca en archivos):

```sh
node deploy/keycloak/provision-mcp.mjs --sandbox --apply --check-user=roberto
```

Servidor, junto a `prestige.env` (el script corre dentro del contenedor del BFF y llega a Keycloak por la red interna; no publica la consola, no reinicia nada y no escribe secretos):

```sh
./provision-mcp.sh                                  # plan
./provision-mcp.sh --apply --check-user=<usuario>   # aplica y revisa a esa persona
```

Crea o actualiza:

- Cliente público `prestige-mcp-client`: authorization code, PKCE S256 obligatorio y consentimiento. Sin password grant, implicit, device ni service account. Token de 15 minutos.
- Scopes por defecto `basic` (aporta `sub`, sin el cual el BFF rechaza el token), `roles` y `profile`; opcionales `prestige:read` y `offline_access`. Claude pide `offline_access` porque Keycloak lo anuncia: si el cliente no lo admite, el inicio de sesión falla con `invalid_scope`.
- Audience mapper con la URL del recurso en `prestige:read`. El claim de tenant viene del atributo del usuario, nunca del cliente.
- Roles autorizados explícitos (admin, sender, signer, platform_admin). La membresía de base de datos se exige en cada petición; quitarla corta el acceso aunque el token no haya expirado.
- Callbacks exactos de Claude (`https://claude.ai/api/mcp/auth_callback` y el mismo en `claude.com`) y loopback `http://localhost/callback` y `http://127.0.0.1/callback`, que Keycloak acepta en cualquier puerto, como necesita Claude Code. Otro cliente MCP: definir `MCP_REDIRECT_URIS` con la lista completa. No se admiten comodines.

`--check-user` pide a Keycloak un token de ejemplo y dice qué le falta a la cuenta: atributo `tenant`, rol de Prestige o rol `offline_access` (lo da el rol por defecto del realm; una cuenta importada puede no tenerlo). Sale con código 2 si falta algo. No revisa la membresía en la base de Prestige.

No se habilita el registro dinámico (DCR). Los documentos de metadata de cliente (CIMD) siguen siendo experimentales en Keycloak 26.8 y requieren otra imagen; por eso el ID de cliente se escribe a mano al agregar el conector.

Para retirar el acceso de todos: deshabilitar `prestige-mcp-client` en Keycloak o poner `MCP_ENABLED=false`.

## Conexión

- **Claude web, escritorio y móvil**: Conectores → Agregar → Agregar conector personalizado. URL `https://<api>/mcp`, OAuth con tu propio cliente (*Your own OAuth client*), ID `prestige-mcp-client`, sin secreto. En Team y Enterprise lo agrega un Owner una vez y cada persona se conecta con su cuenta. Los datos no se pueden editar después: hay que quitar el conector y volver a agregarlo.
- **Claude Code**: `claude mcp add --transport http --client-id prestige-mcp-client prestige https://<api>/mcp` y después `claude mcp login prestige`.

Claude llama desde sus servidores: `/mcp` y el Keycloak del realm deben ser alcanzables desde internet. El cliente descubre Keycloak desde el desafío 401 y los metadatos RFC9728. Ningún token pasa por el frontend de Prestige.

### Qué se probó (22 dic 2026)

Keycloak 26.8.2 y Postgres con RLS locales: inicio de sesión y consentimiento en navegador, canje con PKCE, renovación, las cinco herramientas, Claude Code 2.1.356 como cliente real, callback de claude.ai (interceptado), aislamiento entre tenants y corte al quitar la membresía. `provision-mcp.sh` se probó contra un Keycloak en modo producción con hostname HTTPS. Falta conectar Claude al servidor.

GET `/mcp/info` requiere el token web normal y rol admin/platform_admin; entrega configuración pública para la pantalla Conexiones, sin secretos.

## Herramientas

| Herramienta | Datos y límites |
|---|---|
| `prestige_list_processes` | Última versión publicada por proceso del tenant; metadatos, sin XML ni reglas internas. |
| `prestige_list_formats` | Formatos publicados del tenant, tipo y proceso relacionado; sin campos sensibles ni objetos de almacenamiento. |
| `prestige_my_requests` | Solicitudes del solicitante, dueño del expediente o participante autenticado; estado y ejecución resumidos. |
| `prestige_my_tasks` | Tareas activas asignadas a ese usuario; prioridad y vencimiento. |
| `prestige_request_status` | Estado de una solicitud visible para ese usuario y sus propias tareas; no expone errores de infraestructura ni identidades de otros firmantes. |

Listados acotados a `limit` entre 1 y 50 (20 por defecto). Los argumentos adicionales se rechazan. No hay herramientas para publicar, firmar, aprobar, eliminar, descargar PDFs, consultar tablas administrativas ni leer credenciales. Las anotaciones readOnly son descriptivas: la protección real son consultas selectivas sin escrituras y filtros tenant/actor.

## Verificación reproducible

Con el cliente provisionado, contra local o contra el servidor:

```sh
node backend/bff/scripts/verify-mcp-oauth.mjs
MCP_RESOURCE_URL=https://<api>/mcp node backend/bff/scripts/verify-mcp-oauth.mjs
```

Abrir la URL de autorización que imprime y completar login y consentimiento con una cuenta con membresía activa. Usa un puerto libre distinto cada vez y los mismos scopes que Claude. Verifica metadata y 401, canje, renovación, negociación MCP, cinco herramientas, llamadas reales y rechazo de tenant ajeno y Origin hostil. No imprime ni almacena tokens o contraseñas. Límite de 5 minutos.

## Referencias oficiales

- [MCP Authorization 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization): discovery de recurso, audience binding, preregistro y PKCE.
- [SDK TypeScript oficial](https://github.com/modelcontextprotocol/typescript-sdk): transporte Streamable HTTP y schemas de protocolo.
- [Autenticación de conectores de Claude](https://claude.com/docs/connectors/building/authentication): callbacks, scopes, PKCE y tiempos límite.
- [Keycloak OIDC](https://www.keycloak.org/securing-apps/oidc-layers) y [administración](https://www.keycloak.org/docs/latest/server_admin/index.html): discovery, clientes públicos, audience mappers y PKCE.
