-- Firma multilateral: el libro lleva el tenant de la solicitud (ADR-004), como el resto de las tablas con datos de tenant.
-- Las filas existentes lo heredan de su solicitud; una fila sin solicitud ya no puede usarse y se descarta.

ALTER TABLE "MultilateralSignature" ADD COLUMN "tenantId" TEXT;

UPDATE "MultilateralSignature" m
SET "tenantId" = r."tenantId"
FROM "SignatureRequest" r
WHERE r."id" = m."signatureRequestId";

DELETE FROM "MultilateralSignature" WHERE "tenantId" IS NULL;

ALTER TABLE "MultilateralSignature" ALTER COLUMN "tenantId" SET NOT NULL;

CREATE INDEX "MultilateralSignature_tenantId_idx" ON "MultilateralSignature"("tenantId");
