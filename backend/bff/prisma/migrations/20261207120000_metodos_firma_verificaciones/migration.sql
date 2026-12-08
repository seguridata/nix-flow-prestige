-- Métodos de firma y verificaciones nuevos (dic 2026):
--  * Métodos SSH, CERTIFICADO_UNICO y VIDEOFIRMA.
--  * Candados por solicitud: OTP (correo o TOTP) y escaneo de INE sin validar.
--  * Se retira la política kycPolicy (vigencia de 90 días / re-verificación), por decisión del dueño.
--  * Passkey ligada al documento: la aserción cruda se conserva para verificarla sin el BFF.
--  * Código público del verificador (QR).
--  * Tablas nuevas con tenantId y la misma política RLS de la etapa 1 (ADR-004).

-- CreateEnum
CREATE TYPE "OtpChannel" AS ENUM ('NONE', 'EMAIL', 'TOTP');

-- AlterEnum


ALTER TYPE "SignatureMethod" ADD VALUE 'SSH';
ALTER TYPE "SignatureMethod" ADD VALUE 'CERTIFICADO_UNICO';
ALTER TYPE "SignatureMethod" ADD VALUE 'VIDEOFIRMA';

-- AlterTable
ALTER TABLE "DocumentTemplate" DROP COLUMN "kycPolicy",
ADD COLUMN     "otpChannel" "OtpChannel" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "requireIdScan" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "EnvelopeTemplate" DROP COLUMN "kycPolicy",
ADD COLUMN     "otpChannel" "OtpChannel" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "requireIdScan" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "EvidenceManifest" ADD COLUMN     "ceremonies" JSONB;

-- AlterTable
ALTER TABLE "PasskeyAssertion" ADD COLUMN     "authenticatorData" BYTEA,
ADD COLUMN     "clientDataJSON" BYTEA,
ADD COLUMN     "documentHash" TEXT,
ADD COLUMN     "signature" BYTEA;

-- AlterTable
ALTER TABLE "SignatureRequest" DROP COLUMN "kycPolicy",
ADD COLUMN     "otpChannel" "OtpChannel" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "requireIdScan" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "verificationCode" TEXT;

-- DropEnum
DROP TYPE "KycPolicy";

-- CreateTable
CREATE TABLE "SignerOtpChallenge" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "signatureRequestId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "channel" "OtpChannel" NOT NULL,
    "codeHash" TEXT,
    "sentTo" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignerOtpChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TotpEnrollment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "secretCipher" TEXT NOT NULL,
    "secretEnc" JSONB NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "lastUsedStep" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TotpEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SshPublicKey" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SshPublicKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignerIdCapture" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "signatureRequestId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "frontObjectKey" TEXT NOT NULL,
    "frontEnc" JSONB NOT NULL,
    "frontSha256" TEXT NOT NULL,
    "frontMime" TEXT NOT NULL,
    "backObjectKey" TEXT NOT NULL,
    "backEnc" JSONB NOT NULL,
    "backSha256" TEXT NOT NULL,
    "backMime" TEXT NOT NULL,
    "validated" BOOLEAN NOT NULL DEFAULT false,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignerIdCapture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoSignChallenge" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "signatureRequestId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "phrase" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "videoObjectKey" TEXT,
    "videoEnc" JSONB,
    "videoSha256" TEXT,
    "videoMime" TEXT,
    "transcript" TEXT,
    "matchScore" DOUBLE PRECISION,
    "verifiedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoSignChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignatureCeremonyProof" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "signatureRequestId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "objectKey" TEXT,
    "enc" JSONB,
    "sha256" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignatureCeremonyProof_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SignerOtpChallenge_tenantId_signatureRequestId_signerId_idx" ON "SignerOtpChallenge"("tenantId", "signatureRequestId", "signerId");

-- CreateIndex
CREATE UNIQUE INDEX "TotpEnrollment_tenantId_userId_key" ON "TotpEnrollment"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "SshPublicKey_tenantId_userId_idx" ON "SshPublicKey"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "SshPublicKey_tenantId_fingerprint_key" ON "SshPublicKey"("tenantId", "fingerprint");

-- CreateIndex
CREATE INDEX "SignerIdCapture_tenantId_idx" ON "SignerIdCapture"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SignerIdCapture_signatureRequestId_signerId_key" ON "SignerIdCapture"("signatureRequestId", "signerId");

-- CreateIndex
CREATE INDEX "VideoSignChallenge_tenantId_signatureRequestId_signerId_idx" ON "VideoSignChallenge"("tenantId", "signatureRequestId", "signerId");

-- CreateIndex
CREATE INDEX "SignatureCeremonyProof_tenantId_signatureRequestId_idx" ON "SignatureCeremonyProof"("tenantId", "signatureRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "SignatureRequest_verificationCode_key" ON "SignatureRequest"("verificationCode");


ALTER TABLE "SignerOtpChallenge" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignerOtpChallenge";
CREATE POLICY tenant_isolation ON "SignerOtpChallenge"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "TotpEnrollment" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "TotpEnrollment";
CREATE POLICY tenant_isolation ON "TotpEnrollment"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "SshPublicKey" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SshPublicKey";
CREATE POLICY tenant_isolation ON "SshPublicKey"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "SignerIdCapture" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignerIdCapture";
CREATE POLICY tenant_isolation ON "SignerIdCapture"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "VideoSignChallenge" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "VideoSignChallenge";
CREATE POLICY tenant_isolation ON "VideoSignChallenge"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "SignatureCeremonyProof" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignatureCeremonyProof";
CREATE POLICY tenant_isolation ON "SignatureCeremonyProof"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');
