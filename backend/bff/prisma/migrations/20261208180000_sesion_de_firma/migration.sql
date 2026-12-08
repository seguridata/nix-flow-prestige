-- Sesión de firma: passkey y código se verifican UNA vez para un lote fijo de solicitudes.
-- Solo agrega una tabla y columnas nulas: no reescribe filas ni bloquea tablas en uso.
CREATE TABLE "SigningSession" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "manifestHash" TEXT NOT NULL,
    "requirePasskey" BOOLEAN NOT NULL DEFAULT false,
    "otpChannels" "OtpChannel"[] DEFAULT ARRAY[]::"OtpChannel"[],
    "requireIdScan" BOOLEAN NOT NULL DEFAULT false,
    "passkeyAssertionId" TEXT,
    "passkeyVerifiedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SigningSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SigningSession_tenantId_signerId_createdAt_idx" ON "SigningSession"("tenantId", "signerId", "createdAt");

ALTER TABLE "PasskeyAssertion" ADD COLUMN "signingSessionId" TEXT;
CREATE INDEX "PasskeyAssertion_signingSessionId_idx" ON "PasskeyAssertion"("signingSessionId");

ALTER TABLE "SignerOtpChallenge" ADD COLUMN "signingSessionId" TEXT;
CREATE INDEX "SignerOtpChallenge_signingSessionId_idx" ON "SignerOtpChallenge"("signingSessionId");
CREATE INDEX "SignerOtpChallenge_tenantId_signerId_createdAt_idx" ON "SignerOtpChallenge"("tenantId", "signerId", "createdAt");

-- ADR-004: misma política de aislamiento por tenant que el resto de tablas con tenantId.
ALTER TABLE "SigningSession" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SigningSession";
CREATE POLICY tenant_isolation ON "SigningSession"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');
