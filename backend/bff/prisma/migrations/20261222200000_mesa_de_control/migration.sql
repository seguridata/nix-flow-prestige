-- Mesa de control de altas: una persona aprueba, pide corrección o rechaza, y queda quién, cuándo y por qué.
-- Son columnas de "OnboardingCase", así que heredan su política RLS. Solo agrega: la versión anterior del BFF sigue
-- funcionando mientras no haya altas en CORRECCION.
ALTER TYPE "OnboardingStatus" ADD VALUE IF NOT EXISTS 'CORRECCION' BEFORE 'HABILITADO';

ALTER TABLE "OnboardingCase"
  ADD COLUMN "submittedAt" TIMESTAMP(3),
  ADD COLUMN "correctionItems" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "reviewReason" TEXT,
  ADD COLUMN "reviewedBy" TEXT,
  ADD COLUMN "reviewedByName" TEXT,
  ADD COLUMN "reviewedAt" TIMESTAMP(3);

-- Altas con todas sus pruebas que se quedaron en un paso anterior (la INE se reemplazó después de la selfie).
UPDATE "OnboardingCase"
SET "status" = 'EN_REVISION'
WHERE "status" IN ('DATOS', 'INE', 'PRUEBA_VIDA')
  AND jsonb_typeof("ineFront") = 'object' AND jsonb_typeof("ineBack") = 'object' AND jsonb_typeof("selfie") = 'object';

UPDATE "OnboardingCase" SET "submittedAt" = "updatedAt" WHERE "status" = 'EN_REVISION';
