-- ADR-009: reglas Y/O de métodos por firmante y avance parcial.
ALTER TABLE "Signer" ADD COLUMN "completedMethods" "SignatureMethod"[] DEFAULT ARRAY[]::"SignatureMethod"[],
ADD COLUMN "methodRule" JSONB;
