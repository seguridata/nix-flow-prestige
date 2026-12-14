-- RLS: el modo sistema deja de ser un ajuste que cualquiera puede fijar (ADR-004, riesgo residual).
--
-- Antes, las políticas aceptaban `app.bypass = 'on'`, y el propio rol de la app (prestige_app) podía fijarlo: una
-- inyección de SQL bastaba para ver todos los tenants. Ahora el modo sistema exige una credencial propia: `app.bypass`
-- debe traer el secreto RLS_SYSTEM_SECRET, cuyo SHA-256 vive en una tabla que solo el dueño de la base lee. El secreto
-- está solo en el entorno del BFF y del worker; ni el rol de la app ni la API de datos pueden leer el hash ni cambiarlo.
--
-- Transición: mientras no haya hash registrado, se acepta `on` como antes (modo heredado) para no romper un ambiente que
-- todavía no tenga el secreto. El entrypoint del BFF registra el hash con el rol dueño (MIGRATE_DATABASE_URL).
--
-- La llamada va envuelta en `(SELECT ...)` para que Postgres la evalúe una vez por consulta (InitPlan) y no por fila.

CREATE SCHEMA IF NOT EXISTS prestige_private;
REVOKE ALL ON SCHEMA prestige_private FROM PUBLIC;
GRANT USAGE ON SCHEMA prestige_private TO PUBLIC;

CREATE TABLE IF NOT EXISTS prestige_private.rls_system_secret (
  id          integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  hash        bytea NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON prestige_private.rls_system_secret FROM PUBLIC;

-- ¿La transacción actual está en modo sistema? SECURITY DEFINER: lee la tabla con los permisos del dueño.
CREATE OR REPLACE FUNCTION prestige_private.rls_system() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, prestige_private
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM prestige_private.rls_system_secret)
      THEN coalesce(current_setting('app.bypass', true), '') = 'on'
    ELSE EXISTS (
      SELECT 1 FROM prestige_private.rls_system_secret s
      WHERE s.hash = sha256(convert_to(coalesce(current_setting('app.bypass', true), ''), 'UTF8'))
    )
  END
$$;
REVOKE ALL ON FUNCTION prestige_private.rls_system() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prestige_private.rls_system() TO PUBLIC;

-- ¿Hay secreto registrado? (para el chequeo de arranque; no revela el hash).
CREATE OR REPLACE FUNCTION prestige_private.rls_system_configured() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, prestige_private
AS $$ SELECT EXISTS (SELECT 1 FROM prestige_private.rls_system_secret) $$;
REVOKE ALL ON FUNCTION prestige_private.rls_system_configured() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prestige_private.rls_system_configured() TO PUBLIC;

-- Registrar o rotar el hash: solo el dueño (sin GRANT a nadie más).
CREATE OR REPLACE FUNCTION prestige_private.set_rls_system_hash(new_hash bytea) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, prestige_private
AS $$
  INSERT INTO prestige_private.rls_system_secret (id, hash, "updatedAt") VALUES (1, new_hash, now())
  ON CONFLICT (id) DO UPDATE SET hash = EXCLUDED.hash, "updatedAt" = now()
$$;
REVOKE ALL ON FUNCTION prestige_private.set_rls_system_hash(bytea) FROM PUBLIC;

-- Reescribe TODAS las políticas que aceptaban `app.bypass = 'on'` para que pregunten a rls_system().
DO $$
DECLARE
  p record;
  pattern constant text := $re$current_setting\('app\.bypass'::text, true\) = 'on'::text$re$;
  repl constant text := '(SELECT prestige_private.rls_system())';
  new_using text;
  new_check text;
  stmt text;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (coalesce(qual, '') LIKE '%app.bypass%' OR coalesce(with_check, '') LIKE '%app.bypass%')
  LOOP
    new_using := CASE WHEN p.qual IS NULL THEN NULL ELSE regexp_replace(p.qual, pattern, repl, 'g') END;
    new_check := CASE WHEN p.with_check IS NULL THEN NULL ELSE regexp_replace(p.with_check, pattern, repl, 'g') END;
    IF coalesce(new_using, '') LIKE '%app.bypass%' OR coalesce(new_check, '') LIKE '%app.bypass%' THEN
      RAISE EXCEPTION 'Política %.% (%): forma de app.bypass no reconocida', p.schemaname, p.tablename, p.policyname;
    END IF;
    stmt := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
    IF new_using IS NOT NULL THEN stmt := stmt || ' USING (' || new_using || ')'; END IF;
    IF new_check IS NOT NULL THEN stmt := stmt || ' WITH CHECK (' || new_check || ')'; END IF;
    EXECUTE stmt;
  END LOOP;
END $$;
