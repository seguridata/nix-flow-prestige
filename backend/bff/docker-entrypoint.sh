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

  # Llave del modo sistema de RLS: registra su SHA-256 (nunca la llave) con el rol dueño. Idempotente.
  if [ -n "${RLS_SYSTEM_KEY:-}" ]; then
    echo "[entrypoint] registro de la llave del modo sistema de RLS"
    node -e '
      const k = process.env.RLS_SYSTEM_KEY.trim();
      if (k.length < 32) { console.error("RLS_SYSTEM_KEY debe tener al menos 32 caracteres"); process.exit(1); }
      const h = require("crypto").createHash("sha256").update(k, "utf8").digest("hex");
      process.stdout.write(`INSERT INTO prestige_rls.system_key (key_hash, label) VALUES (decode(\x27${h}\x27, \x27hex\x27), \x27entrypoint\x27) ON CONFLICT (key_hash) DO NOTHING;`);
    ' | DATABASE_URL="${MIGRATE_DATABASE_URL:-$DATABASE_URL}" \
      /opt/prisma-cli/node_modules/.bin/prisma db execute --stdin --schema ./prisma/schema.prisma
  fi
fi

exec "$@"
