-- Búsqueda avanzada (GET /search): índices para los criterios de fecha y estado. Solo agrega índices; no toca datos.
-- CreateIndex
CREATE INDEX IF NOT EXISTS "SignatureRequest_tenantId_status_createdAt_idx" ON "SignatureRequest"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SignatureRequest_requestedBy_idx" ON "SignatureRequest"("requestedBy");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Signer_status_signedAt_idx" ON "Signer"("status", "signedAt");
