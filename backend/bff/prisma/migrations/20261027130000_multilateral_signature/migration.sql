-- Firma multilateral: nuevo método de firma y el id del proceso remoto por solicitud.
-- El valor del enum no se usa en esta misma migración, así que puede agregarse dentro de la transacción.

-- AlterEnum
ALTER TYPE "SignatureMethod" ADD VALUE 'MULTILATERAL';

-- AlterTable
ALTER TABLE "SignatureRequest" ADD COLUMN     "multilateralProcessId" TEXT;
