-- Firma multilateral en el cliente: el libro distingue pedir el hash (BEGUN) de la firma ya registrada (REGISTERED).
-- Las filas existentes eran firmas registradas, así que el estado por defecto es REGISTERED.

-- AlterTable
ALTER TABLE "MultilateralSignature"
    ADD COLUMN "state" TEXT NOT NULL DEFAULT 'REGISTERED',
    ADD COLUMN "hash" TEXT,
    ADD COLUMN "certificateDer" TEXT,
    ADD COLUMN "begunAt" TIMESTAMP(3),
    ALTER COLUMN "signatureHash" DROP NOT NULL,
    ALTER COLUMN "pkcs7" DROP NOT NULL;
