# RLS (ADR-004, segunda cerradura)

Qué hay: el tenant se fija por consulta (`src/prisma/rls.ts`) y Postgres filtra con las políticas de las migraciones
`20261201140000_rls_etapa1_firma` y `20261201150000_rls_etapa3_resto`. Con `RLS_ENABLED` sin definir no cambia nada.

## Activarlo en un ambiente (etapa 4 en staging, luego producción)
1. Como DUEÑO de la base: `psql "$OWNER_URL" -v app_password="$APP_PASSWORD" -f prisma/rls/app-role.sql`.
2. `prisma migrate deploy` sigue corriendo con el rol dueño.
2b. Llave del modo sistema: genera `RLS_SYSTEM_KEY` (`openssl rand -base64 48`). En contenedor, el entrypoint registra su SHA-256
   al migrar (con `MIGRATE_DATABASE_URL`, etiqueta `entrypoint`). A mano, como dueño:
   `psql "$OWNER_URL" -v system_key="$RLS_SYSTEM_KEY" -v label=<ambiente-fecha> -f prisma/rls/system-key.sql`. La base guarda
   solo su SHA-256 en `prestige_rls.system_key`, que `prestige_app` no puede leer; la misma llave va en el BFF y el worker.
3. La app usa `DATABASE_URL` con el rol `prestige_app` y `RLS_ENABLED=true` (al arrancar verifica que el rol esté sujeto a RLS;
   en producción falla si es dueño o tiene BYPASSRLS).
4. Revisar el log: el aviso «SQL crudo sin tenant…» marca consultas que con RLS no devolverían filas.
5. Rollback: volver `DATABASE_URL` al rol dueño y quitar `RLS_ENABLED`.

## Modo sistema (`runAsSystem`)
Desde la migración `20261214220000_rls_rol_de_sistema` las políticas ya no aceptan `app.bypass`: piden
`(SELECT prestige_rls.is_system())`, que solo es verdadero si la transacción fijó `app.system_key` con la llave registrada.
Una inyección de SQL con el rol de la app no puede leer la tabla de llaves ni adivinar la llave, así que no cruza tenants.
Rotación: registrar la llave nueva, cambiar `RLS_SYSTEM_KEY`, reiniciar BFF y worker y borrar la fila vieja por su etiqueta.
Política nueva: usa `(SELECT prestige_rls.is_system())`, nunca `app.bypass` (`rls.sweep.spec.ts` lo revisa).

## Reglas para código nuevo
- Consultas de modelos con tenant: llevan `tenantId` en `where`/`data` (la guarda ADR-004 ya lo exige); RLS lo toma de ahí.
- SQL crudo y tablas hijas sin `tenantId`: dentro de una petición ya hay tenant; en workers usa `runWithTenant(tenant, …)`;
  para barridos de todos los tenants usa `runAsSystem(motivo, …)`.
- Dentro de `$transaction(async tx => …)` usa `tx`; no se puede cambiar de tenant dentro de una transacción.
- Tabla nueva con datos de tenant: `tenantId` + política `tenant_isolation` (copia una migración); si es hija, agrégala a
  `RLS_CHILD_MODELS` y dale política por su padre. `src/prisma/rls.sweep.spec.ts` falla si falta.

## Probar contra Postgres real
`src/prisma/rls.pg.spec.ts` (mecánica de RLS) y `src/signature-requests/sign-methods.rls.pg.spec.ts` (firmas PASSKEY,
AUTÓGRAFA y BIOMETRÍA de punta a punta, sello RFC 3161 por evento con TSA local y carreras P2002). Se omiten sin base;
el CI las corre en el paso «RLS en Postgres real». Ver el encabezado de cada archivo. Nunca contra una base compartida.

## Notas del despliegue en el servidor de desarrollo (Supabase)
- Pooler de Supabase: el usuario lleva el sufijo del proyecto (`prestige_app.<ref>`); se probó en el puerto 5432 (modo sesión).
  `set_config(..., true)` es local a la transacción, así que también sirve en modo transacción.
- El compose del servidor tiene `MIGRATE_DATABASE_URL` (rol dueño, lo usa solo el entrypoint al migrar) y `RLS_ENABLED`.
- Rollback rápido en el servidor: en `prestige.env`, `DATABASE_URL` = el valor de `MIGRATE_DATABASE_URL`, `RLS_ENABLED=false`,
  y `docker compose --env-file prestige.env up -d --no-deps bff worker`. La imagen anterior queda como `prestige-bff:prod-prev-<fecha>`.
- Con `NODE_ENV=production` y `RLS_ENABLED=true`, el BFF no arranca si el rol de conexión es dueño o tiene BYPASSRLS.
