> **Fuente de la verdad (17 oct 2026):** la [página de Notion de Prestige](https://app.notion.com/p/3fac115acdaa812884a9de319b704baa) manda sobre estado, pendientes y decisiones. El [espejo en el repo](ESTADO-Y-PENDIENTES.md) lo replica; los documentos históricos y las especificaciones técnicas conservan su alcance.

# Arquitectura multitenant y de escala de Prestige

Evaluación del código al 2026-10-15 contra dos objetivos: **1) multitenant estricto** y **2) escalable horizontalmente**.
Este documento dice qué se verificó, qué quedó hecho, qué quedó parcial y qué sigue pendiente. No se declara hecho nada que no se haya probado.

## 1. Modelo

**Tenancy "pool"**: una sola copia de la aplicación sirve a todos los tenants; el aislamiento es lógico, por `tenantId`.
El tenant sale del token (claim `tenant`, slug) y `TenantContextGuard` lo valida contra `TenantMembership` (cierra en falso).
El header `X-Tenant-Id` solo puede elegir entre tenants a los que el usuario ya pertenece.

```mermaid
graph TD
  U[Navegador] --> W[web Next.js<br/>sin estado]
  W -->|proxy con lista blanca de headers| B[BFF NestJS<br/>sin estado, N réplicas]
  T[Temporal worker<br/>sin estado, N réplicas] -->|HMAC + tenantId en el body| B
  B --> PG[(Postgres<br/>tenantId en cada fila)]
  B --> R[(Redis<br/>claves con tenant)]
  B --> S3[(S3<br/>prefijo por tenant)]
  B --> K[Keycloak<br/>1 realm, claim tenant]
  B -. propone, nunca publica .-> LLM[Proveedor de IA]
```

## 2. Aislamiento por tenant: estado

| Capa | Mecanismo | Estado |
|---|---|---|
| Identidad | Claim `tenant` + membresía activa en tenant activo (HTTP, MCP y WebSocket); los roles del realm se recortan a los de la membresía del tenant elegido | Hecho (roles por tenant y WebSocket: 2026-12-08) |
| RLS en Postgres | Política `tenant_isolation` en las 42 tablas de negocio; la app usa el rol `prestige_app` (sin BYPASSRLS ni dueño); `app.tenant`/`app.bypass` por transacción | Hecho y activo en el servidor dev (verificado en vivo el 2026-12-08) |
| Filas de negocio | `tenantId` obligatorio en servicios; sin tenant devuelven vacío o 404 (antes omitían el filtro) | Hecho en cases, solicitudes, evidencia, inbox, documentos, onboarding |
| Flujos y procesos | `ProcessDefinition.tenantId`; `platform` = semillas de solo lectura; editar una crea copia propia | Hecho (migración aplicada y probada en el stack) |
| Caché y contadores | Claves con tenant: procesos, cuota de IA, idempotencia, presencia | Hecho |
| Objetos S3 | `<tipo>/<tenant>/…` y `assertTenantKey`; se toleran con aviso 3 formatos antiguos | Parcial: falta backfill de claves antiguas y validar dentro de `getObject`/`deleteObject` |
| Cifrado | DEK por objeto; llave maestra global con `kid` y AAD de tenant listos | Parcial: el AAD no se activa de punta a punta (pasar tenant a `putObject`/`getObject`) |
| Firma digital | P12 por tenant; en producción no se autogenera la CA | Parcial: CA única; falta CA intermedia por tenant |
| Evidencia | Clave Ed25519 del manifiesto global; en producción no emite sin firma | Parcial: falta `keyId` por tenant |
| Workflows | `${tenant}:${proceso}:${solicitud}` y memo `tenantId`; los en curso conservan su id | Parcial: una sola task queue (sin equidad entre tenants) |
| Canal worker → BFF | `tenantId` firmado en el body y comparado con la solicitud (403 si no coincide) | Parcial: secreto compartido único |
| Límites | Rate limit `tenant:actor`; cuota de IA por tenant; semáforo de OCR y biometría | Parcial: falta cuota de almacenamiento y de solicitudes por tenant |
| Observabilidad | `tenantId`, `actorId` y `x-correlation-id` en cada línea de log | Hecho; falta `tenant.id` en los spans y métricas por tenant |
| Ciclo de vida | Alta con políticas por defecto; suspender (pausa webhooks, DLQ) y reactivar | Hecho; **exportar y purgar no existen** |
| Front | `QueryClient` se limpia al cambiar de tenant o usuario; proxy con lista blanca y `no-store` | Hecho; branding fijo "SeguriData" sin resolver |

**Dos cerraduras.** 1) La extensión `src/prisma/tenant-guard.ts` rechaza consultas y altas sin `tenantId` (`TENANT_GUARD=enforce`, por defecto en todos los entornos desde el 2026-12-08; `log`/`off` solo explícitos). 2) RLS en Postgres (`src/prisma/rls.ts` + migraciones `rls_*`): cada consulta fija `app.tenant` en su transacción y, dentro de una petición autenticada, una consulta que pida otro tenant se rechaza antes de llegar a la base (en `TenantMembership` y `Policy` se compara con el UUID del tenant de la petición). Sin tenant la consulta no ve filas (falla cerrado). En producción el BFF no arranca si el rol de conexión es dueño de las tablas o tiene BYPASSRLS.

**Riesgo residual (abierto).** El modo sistema (`runAsSystem`) se activa con `app.bypass=on`, que el propio rol `prestige_app` puede fijar: una inyección de SQL podría usarlo. Cierre previsto: un rol de sistema aparte con BYPASSRLS y su propia conexión, solo para el worker, los ticks y las rutas `@RlsSystem`.

**Estado de la guarda (ADR-004).** El código quedó listo para `TENANT_GUARD=enforce`: ningún servicio ni controlador de `backend/bff/src` deja una consulta masiva o un alta sin `tenantId` (lo comprueban `tenant-guard.sweep.spec.ts`, barrido estático, y `tenant-guard.enforce.spec.ts`, que ejecuta los servicios corregidos contra el cliente real con la guarda en `enforce`). `TenantMembership` y `Policy` guardan el uuid del `Tenant`: se filtran por columna con `TenantIdResolver` (slug→uuid, caché Redis 5 min) y no por la relación `tenant`. **Validado en desarrollo el 2026-10-16** con el BFF y el worker en `TENANT_GUARD=enforce` y toda la batería de punta a punta (tablas, formatos digitales, anexos, caso de Adquisiciones): 0 rechazos de la guarda y 0 errores 5xx. Desde el 2026-12-08 `enforce` es el modo por defecto también en producción (el servidor dev corrió en `log` sin rechazos). Excepciones que siguen, todas con razón escrita: `TenantContextGuard` (membresías del usuario entre tenants, `runAsSystem`), SLO global de plataforma y verificación global de la cadena de auditoría (`runAsSystem`), y los ticks del reconciliador de Temporal y de la bandeja de salida (`SYSTEM_EXCEPTIONS`). Las consultas SQL crudas (`$queryRaw`/`$executeRaw`) no pasan por la guarda y se revisan a mano.

`tenantId` es NOT NULL en todas las tablas de negocio salvo `UserNotification` (11 filas huérfanas sin tenant determinable; revisión manual). `OutOfOffice` es único por `(tenantId, userId)`.

## 3. Escala horizontal: estado

Sin estado y listos para réplicas: BFF, worker y front. El estado vive en Postgres, Redis y S3.

Hecho: leases en Redis con latido para los ticks (sin transacción abierta durante I/O externo); entregas de webhook reclamadas antes del fetch;
anti-replay del worker en Redis; presencia en Redis; `/operations/health/live` y `/ready` (503 si falla Postgres); límites y tiempo de gracia del worker;
paginación opcional en `GET /drive/contents`; interceptor `Idempotency-Key` (Redis, por tenant y actor); `Dockerfile` del front; base de Kubernetes en `deploy/k8s`.

Cuellos de botella esperados, en orden:
1. **PKI en disco local**: con varias réplicas hay que montarla como Secret o pasar a KMS/PKCS#11 (`KEY_CUSTODIAN=pkcs11`).
2. **OCR y biometría dentro de la petición**: hoy acotados con semáforo (503 si se llena); lo correcto es una actividad de Temporal.
3. **Estampado de PDF y cifrado AES en el hilo principal**: bloquean el event loop con PDFs grandes.
4. **Conexiones a Postgres**: dimensionar `connection_limit` por réplica o usar PgBouncer en modo transacción.
5. **Índices**: `WorkflowRun(status, updatedAt)` y `(tenantId, createdAt)` en solicitudes, documentos y auditoría ya existen (migración 20261016100000).
6. **Listados del front sin paginación ni virtualización**: pide parámetros `limit`/`cursor` que hoy casi ningún endpoint tiene.

## 4. Decisiones (ADR)

**ADR-001 Pool, no silo.** Una copia de la app para todos. Más barato y simple de operar; el costo es que el aislamiento es responsabilidad del código.
Para un cliente que exija aislamiento físico: despliegue aparte (namespace y base propios) con la misma imagen, o worker dedicado por tier.

**ADR-002 El tenant sale del token, no del cliente.** El header solo selecciona entre membresías existentes. Alternativas descartadas: subdominio por tenant, realm por tenant.

**ADR-003 Las definiciones de proceso pertenecen a un tenant o a `platform`.** Antes eran un catálogo global que cualquier admin podía alterar. Costo: la migración atribuye los flujos existentes al tenant del formato que los usa o a `seguridata`; revisar en bases con varios tenants.

**ADR-004 Defensa en profundidad: dos cerraduras antes de abrir a más tenants.** Estado: **aceptado e implementado** (revisado el 2026-12-14).
- *Decisión.* El aislamiento no depende de un solo mecanismo: 1) la extensión de Prisma `tenant-guard.ts` rechaza consultas masivas y altas de modelos con tenant que no lleven `tenantId` (no valida operaciones por `id`/unique: se cargan antes con tenant); 2) RLS en Postgres: cada consulta fija `app.tenant` con `set_config(..., true)` dentro de su transacción y la política `tenant_isolation` filtra la fila. Sin tenant no se ve nada (falla cerrado).
- *Por qué se hizo por etapas.* RLS exige que toda consulta corra en una transacción con contexto (el pool no garantiza la misma conexión) y que ticks y worker tengan una salida explícita; por eso primero se hizo la guarda (oct 2026) y después RLS (etapas 1–4, `src/prisma/rls.ts`, migraciones `rls_*`, dic 2026), sin romper las consultas existentes.
- *Hecho.* `TENANT_GUARD=enforce` por defecto en todos los entornos desde el 2026-12-08 (barridos `tenant-guard.sweep.spec.ts`, `rls.sweep.spec.ts`). RLS en las 42 tablas de negocio, activo en el servidor dev con el rol `prestige_app` (sin dueño ni BYPASSRLS; en producción el BFF no arranca si el rol lo es). Roles recortados a los de `TenantMembership` del tenant elegido y WebSocket con membresía (PR #31). Prueba de aislamiento con un tenant de prueba en el servidor dev, sin fugas.
- *Abierto.* 1) Rol de sistema aparte con BYPASSRLS y conexión propia para `runAsSystem` (hoy `app.bypass=on` lo puede fijar `prestige_app`: una inyección de SQL podría usarlo). 2) Pruebas de los métodos PASSKEY, AUTÓGRAFA y BIOMETRÍA de punta a punta con RLS activo. 3) Validar con un segundo tenant real (portal público, verificador y worker). Los tres están en curso por separado; hasta que se fusionen siguen pendientes.
- *Rollback.* `DATABASE_URL` al rol dueño y `RLS_ENABLED=false` (ver `backend/bff/prisma/rls/README.md`).

**ADR-005 Leases en Redis para los ticks.** El lock de advisory de Postgres retiene una conexión mientras corre el trabajo. Alternativa descartada: lock de sesión (el pool de Prisma no garantiza la misma conexión). Sin Redis se cae al lock transaccional.

**ADR-006 La IA propone y nunca publica.** Todo entra como borrador y pasa por `validateFlow`/`parseTemplateMeta`; los datos personales se enmascaran y la cuota es por tenant. Pendiente de legal: que los textos puedan salir al proveedor.

**ADR-007 Purga de tenants por jobs, con cripto-borrado.** Diseño: suspender → exportar → ventana de retención → purga por job de Temporal con registro de auditoría. Solo el primer paso existe; la purga es destructiva y requiere aprobación explícita.

## 5. Pendiente, por prioridad

**Alta**
- Rol de sistema aparte (BYPASSRLS) para `runAsSystem`, en lugar de `app.bypass` fijable por `prestige_app` (en curso, sin fusionar al 2026-12-14).
- Pruebas de PASSKEY, AUTÓGRAFA y BIOMETRÍA con RLS activo (en curso, sin fusionar al 2026-12-14).
- TSA propia en lugar de freetsa.org para el sello RFC 3161 en producción, y custodia de llaves por hardware (hoy `KEY_CUSTODIAN` es software).
- Validar el aislamiento con un segundo tenant real en el servidor (portal público, verificador y worker incluidos).
- `UserNotification.tenantId` sigue nullable: resolver las 11 filas huérfanas y contraer.
- PKI fuera del disco local (Secret o KMS) antes de la segunda réplica.
- Aprobación de legal para enviar texto de documentos al proveedor de IA.

**Media**
- ~~Activar `STORAGE_REQUIRE_TENANT_AAD=true`~~: activo en el servidor dev desde el 2026-12-08 (verificación 19/19). Falta el backfill de claves S3 antiguas.
- Cola de Temporal por tier y secreto de worker por entorno.
- Mover OCR, biometría y estampado de PDF a Temporal.
- Índices de base de datos y PgBouncer.
- Cuota de almacenamiento y de solicitudes por tenant, y exportación por tenant (en curso, sin fusionar al 2026-12-14).
- Branding por tenant (hoy fijo; en curso, sin fusionar al 2026-12-14) y `tenant.id` en spans y métricas.

**Baja / infraestructura**
- Exportar y purgar tenants (ADR-007).
- Keycloak en modo producción (hoy `start-dev` con admin/admin y usuarios demo), Temporal con autenticación, MinIO sin root.
- CI que construya y escanee las imágenes. Los manifiestos de `deploy/k8s` **no se aplicaron a un clúster**; solo se validó que los YAML parseen.

## 6. Variables nuevas

`DEFAULT_TENANT_SLUG`, `STORAGE_ACTIVE_KID`, `STORAGE_MASTER_KEY_<KID>`, `XAI_API_KEY`, `AI_MODEL`, `AI_RPM_PER_TENANT`, `AI_MONTHLY_PER_TENANT`,
`THROTTLE_{UPLOAD,ONBOARDING,AI}_{LIMIT,TTL_MS}`, `OCR_MAX_CONCURRENCY`, `OCR_MAX_QUEUE`, `BIOMETRIC_MAX_CONCURRENCY`, `BIOMETRIC_MAX_QUEUE`,
`TEMPORAL_MAX_CONCURRENT_ACTIVITIES`, `TEMPORAL_MAX_CACHED_WORKFLOWS`, `TEMPORAL_SHUTDOWN_GRACE_SECONDS`, `KEEP_ALIVE_TIMEOUT_MS`, `HEADERS_TIMEOUT_MS`, `NEXT_OUTPUT`.
