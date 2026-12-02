-- Rol de conexión de la app para RLS. Lo ejecuta el DUEÑO de la base (el mismo que corre las migraciones), una vez por
-- ambiente:   psql "$OWNER_URL" -v app_password="$APP_PASSWORD" -f prisma/rls/app-role.sql
-- Después: DATABASE_URL de la app apunta a este rol, y RLS_ENABLED=true. Las migraciones siguen con el rol dueño.
-- El rol NO es dueño de las tablas ni tiene BYPASSRLS: por eso las políticas sí le aplican (sin FORCE).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'prestige_app') THEN
    CREATE ROLE prestige_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
ALTER ROLE prestige_app PASSWORD :'app_password';

GRANT USAGE ON SCHEMA public TO prestige_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO prestige_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO prestige_app;
-- Tablas y secuencias que creen las migraciones futuras (las crea el dueño que corre este script).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO prestige_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO prestige_app;
-- La app no corre migraciones: nada de CREATE sobre el esquema.
REVOKE CREATE ON SCHEMA public FROM prestige_app;
