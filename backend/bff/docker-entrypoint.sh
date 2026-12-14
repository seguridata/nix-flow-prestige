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

  # Credencial del modo sistema de RLS (migración rls_rol_de_sistema): registra el SHA-256 de RLS_SYSTEM_SECRET con el
  # rol dueño. Solo el hash viaja a la base; el secreto queda en el entorno. Idempotente; también sirve para rotarlo.
  if [ -n "${RLS_SYSTEM_SECRET:-}" ] && [ -n "${MIGRATE_DATABASE_URL:-}" ]; then
    echo "[entrypoint] registrando la credencial de sistema de RLS"
    HASH=$(node -e "process.stdout.write(require('crypto').createHash('sha256').update(process.env.RLS_SYSTEM_SECRET.trim()).digest('hex'))")
    echo "SELECT prestige_private.set_rls_system_hash(decode('${HASH}', 'hex'));" | DATABASE_URL="$MIGRATE_DATABASE_URL" \
      /opt/prisma-cli/node_modules/.bin/prisma db execute --stdin --schema ./prisma/schema.prisma
  fi
fi

exec "$@"
