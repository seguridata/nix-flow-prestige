-- Verificación de identidad con proveedor externo como candados por solicitud (ADR-009): validación de INE (Verificamex)
-- y prueba de vida (Veriff).
-- CreateEnum
CREATE TYPE "IdentityProvider" AS ENUM ('VERIFICAMEX', 'VERIFF');

-- AlterTable
ALTER TABLE "SignatureRequest" ADD COLUMN     "requireIneValidation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "requireLiveness" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SignerIdentityVerification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "signatureRequestId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "provider" "IdentityProvider" NOT NULL,
    "providerRef" TEXT NOT NULL,
    "providerSignerRef" TEXT,
    "providerDocumentRef" TEXT,
    "publicRef" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CREATED',
    "decisionCode" TEXT,
    "reason" TEXT,
    "tries" INTEGER NOT NULL DEFAULT 1,
    "resultObjectKey" TEXT,
    "resultEnc" JSONB,
    "resultSha256" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "SignerIdentityVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SignerIdentityVerification_publicRef_key" ON "SignerIdentityVerification"("publicRef");

-- CreateIndex
CREATE INDEX "SignerIdentityVerification_tenantId_idx" ON "SignerIdentityVerification"("tenantId");

-- CreateIndex
CREATE INDEX "SignerIdentityVerification_signatureRequestId_signerId_idx" ON "SignerIdentityVerification"("signatureRequestId", "signerId");

-- CreateIndex
CREATE UNIQUE INDEX "SignerIdentityVerification_provider_providerRef_key" ON "SignerIdentityVerification"("provider", "providerRef");

-- RLS (ADR-004): misma política que el resto de tablas con tenant; el modo sistema exige la llave registrada.
ALTER TABLE "SignerIdentityVerification" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignerIdentityVerification";
CREATE POLICY tenant_isolation ON "SignerIdentityVerification"
  USING ("tenantId" = current_setting('app.tenant', true) OR (SELECT prestige_rls.is_system()))
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR (SELECT prestige_rls.is_system()));
