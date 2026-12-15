-- Rol de sistema separado (auditoría multitenant, 8 dic 2026).
--
-- Antes, cualquier sesión del rol de la app (prestige_app) podía fijar `app.bypass = 'on'` y ver todos los tenants: una
-- inyección de SQL en la app bastaba para cruzar tenants. Ahora el modo sistema exige una LLAVE que Postgres verifica:
--  - `prestige_rls.system_key` guarda solo el SHA-256 de la llave. Ni prestige_app ni PUBLIC pueden leer esa tabla.
--  - `prestige_rls.is_system()` (SECURITY DEFINER, dueño = quien migra) compara el SHA-256 de `app.system_key` (ajuste
--    local a la transacción) con esa tabla. Sin la llave correcta no hay modo sistema aunque se fije cualquier ajuste.
--  - La app conoce la llave (RLS_SYSTEM_KEY) y la fija como parámetro solo dentro de `runAsSystem`.
-- La tabla nace vacía: hasta registrar la llave (prisma/rls/system-key.sql) nadie está en modo sistema (falla cerrado).

CREATE SCHEMA IF NOT EXISTS prestige_rls;
REVOKE ALL ON SCHEMA prestige_rls FROM PUBLIC;
GRANT USAGE ON SCHEMA prestige_rls TO PUBLIC;

CREATE TABLE IF NOT EXISTS prestige_rls.system_key (
  key_hash   bytea PRIMARY KEY CHECK (octet_length(key_hash) = 32),
  label      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE prestige_rls.system_key FROM PUBLIC;

CREATE OR REPLACE FUNCTION prestige_rls.is_system() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM prestige_rls.system_key k
    WHERE length(coalesce(current_setting('app.system_key', true), '')) >= 32
      AND k.key_hash = sha256(convert_to(current_setting('app.system_key', true), 'UTF8'))
  )
$$;
REVOKE ALL ON FUNCTION prestige_rls.is_system() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prestige_rls.is_system() TO PUBLIC;

-- Reescribe todas las políticas que aceptaban `app.bypass`. `(SELECT prestige_rls.is_system())` se evalúa una vez por
-- consulta (InitPlan), no por fila.
DO $$
DECLARE
  p record;
  old_expr constant text := '(current_setting(''app.bypass''::text, true) = ''on''::text)';
  new_expr constant text := '(SELECT prestige_rls.is_system())';
  sql text;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (coalesce(qual, '') LIKE '%app.bypass%' OR coalesce(with_check, '') LIKE '%app.bypass%')
  LOOP
    sql := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
    IF p.qual IS NOT NULL THEN
      sql := sql || ' USING (' || replace(p.qual, old_expr, new_expr) || ')';
    END IF;
    IF p.with_check IS NOT NULL THEN
      sql := sql || ' WITH CHECK (' || replace(p.with_check, old_expr, new_expr) || ')';
    END IF;
    EXECUTE sql;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND (coalesce(qual, '') LIKE '%app.bypass%' OR coalesce(with_check, '') LIKE '%app.bypass%')
  ) THEN
    RAISE EXCEPTION 'Quedó una política con app.bypass: revisar su expresión a mano';
  END IF;
END $$;
