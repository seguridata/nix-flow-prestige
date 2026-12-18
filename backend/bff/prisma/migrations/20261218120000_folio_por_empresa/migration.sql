-- Folio corto por empresa (PRS-000156): consecutivo por tenant que la base asigna al insertar la solicitud.
-- Lo asigna un disparador y no el código para que ningún camino (API, MCP, flujos, importaciones) quede sin folio ni
-- repita uno. Un candado consultivo por tenant serializa solo las altas de ese tenant; el índice único lo garantiza.
-- Con RLS el disparador corre con el rol de la app y la transacción fijada al tenant de la fila: ve todas las
-- solicitudes de ese tenant (o todas en modo sistema), así que el máximo es correcto.

ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "folio" INTEGER;

-- Solicitudes existentes: folio por orden de creación dentro de cada tenant.
UPDATE "SignatureRequest" sr
SET "folio" = numbered.n
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "tenantId" ORDER BY "createdAt", "id") AS n
  FROM "SignatureRequest"
) numbered
WHERE sr."id" = numbered."id" AND sr."folio" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "SignatureRequest_tenantId_folio_key" ON "SignatureRequest"("tenantId", "folio");

CREATE OR REPLACE FUNCTION prestige_assign_folio() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."folio" IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('prestige.folio:' || NEW."tenantId", 0));
    SELECT COALESCE(MAX("folio"), 0) + 1 INTO NEW."folio"
    FROM "SignatureRequest" WHERE "tenantId" = NEW."tenantId";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "SignatureRequest_assign_folio" ON "SignatureRequest";
CREATE TRIGGER "SignatureRequest_assign_folio"
  BEFORE INSERT ON "SignatureRequest"
  FOR EACH ROW EXECUTE FUNCTION prestige_assign_folio();
