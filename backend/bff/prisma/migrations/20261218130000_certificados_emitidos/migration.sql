-- Registro de los certificados que emite la CA interna: lo consulta el servicio OCSP propio (GET/POST /pki/ocsp) para
-- responder «vigente», «revocado» o «desconocido» con la firma de la AC emisora. Un certificado que no está aquí
-- responde «desconocido» (RFC 6960): nunca se afirma vigente algo que no se emitió.
CREATE TABLE IF NOT EXISTS "IssuedCertificate" (
  "id"               TEXT NOT NULL,
  "serial"           TEXT NOT NULL,
  "tenantId"         TEXT NOT NULL,
  "signerId"         TEXT NOT NULL,
  "subject"          TEXT NOT NULL,
  "purpose"          TEXT NOT NULL,
  "notBefore"        TIMESTAMP(3) NOT NULL,
  "notAfter"         TIMESTAMP(3) NOT NULL,
  "issuedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt"        TIMESTAMP(3),
  "revocationReason" INTEGER,
  "revokedBy"        TEXT,
  CONSTRAINT "IssuedCertificate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "IssuedCertificate_serial_key" ON "IssuedCertificate"("serial");
CREATE INDEX IF NOT EXISTS "IssuedCertificate_tenantId_signerId_idx" ON "IssuedCertificate"("tenantId", "signerId");

-- Aislamiento por tenant como el resto (el servicio OCSP público consulta en modo sistema).
ALTER TABLE "IssuedCertificate" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "IssuedCertificate";
CREATE POLICY tenant_isolation ON "IssuedCertificate"
  USING ("tenantId" = current_setting('app.tenant', true) OR (SELECT prestige_rls.is_system()))
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR (SELECT prestige_rls.is_system()));
