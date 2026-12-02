#!/bin/sh
# Aplica las migraciones pendientes y arranca el proceso. El worker de Temporal
# usa la misma imagen con RUN_MIGRATIONS=false (sólo el BFF migra).
#
# Con RLS, la app se conecta con un rol sin privilegios (prestige_app) que no puede migrar: las migraciones corren con
# MIGRATE_DATABASE_URL (el rol dueño) si está definida; si no, con DATABASE_URL como antes.
set -eu

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "[entrypoint] prisma migrate deploy"
  DATABASE_URL="${MIGRATE_DATABASE_URL:-$DATABASE_URL}" \
    /opt/prisma-cli/node_modules/.bin/prisma migrate deploy --schema ./prisma/schema.prisma
fi

exec "$@"
