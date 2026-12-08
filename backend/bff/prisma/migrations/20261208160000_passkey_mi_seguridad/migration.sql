-- Passkeys en «Mi seguridad»: nombre, último uso y revocación suave.
-- Columnas nulas: no reescribe filas ni bloquea. La revocación no borra la fila porque la llave pública
-- se necesita para re-verificar las pruebas «passkey ligada al documento» ya emitidas. RLS ya cubre la tabla.
ALTER TABLE "PasskeyCredential" ADD COLUMN "label" TEXT;
ALTER TABLE "PasskeyCredential" ADD COLUMN "lastUsedAt" TIMESTAMP(3);
ALTER TABLE "PasskeyCredential" ADD COLUMN "revokedAt" TIMESTAMP(3);
