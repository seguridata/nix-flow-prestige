-- Registra la llave del modo sistema de RLS (ver migración 20261214220000_rls_rol_de_sistema). Lo ejecuta el DUEÑO de la
-- base, una vez por ambiente y en cada rotación:
--   psql "$OWNER_URL" -v system_key="$RLS_SYSTEM_KEY" -v label="servidor-dev-2026-12" -f prisma/rls/system-key.sql
-- Solo se guarda el SHA-256. La misma llave va en RLS_SYSTEM_KEY del BFF y del worker (mínimo 32 caracteres; p. ej.
-- `openssl rand -base64 48`). Rotar: registrar la nueva, cambiar RLS_SYSTEM_KEY, reiniciar y borrar la vieja con
--   DELETE FROM prestige_rls.system_key WHERE label = '<etiqueta vieja>';
\set ON_ERROR_STOP on
SELECT length(:'system_key') >= 32 AS key_ok \gset
\if :key_ok
\else
  SELECT 'La llave debe tener al menos 32 caracteres'::int; -- error a propósito: ON_ERROR_STOP corta el script
\endif
INSERT INTO prestige_rls.system_key (key_hash, label)
VALUES (sha256(convert_to(:'system_key', 'UTF8')), :'label')
ON CONFLICT (key_hash) DO UPDATE SET label = EXCLUDED.label;
