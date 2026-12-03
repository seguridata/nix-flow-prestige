-- Firma multilateral: libro durable de las firmas ya registradas en el servicio remoto.
-- Se escribe fuera de la transacción de firma para que un rollback local no haga olvidar que el
-- servicio ya tiene la firma (evita registrarla dos veces o perder el proceso remoto).

-- CreateTable
CREATE TABLE "MultilateralSignature" (
    "id" TEXT NOT NULL,
    "signatureRequestId" TEXT NOT NULL,
    "signerId" TEXT NOT NULL,
    "processId" TEXT NOT NULL,
    "signatureHash" TEXT NOT NULL,
    "pkcs7" TEXT NOT NULL,
    "certificate" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MultilateralSignature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MultilateralSignature_signatureRequestId_signerId_key" ON "MultilateralSignature"("signatureRequestId", "signerId");

-- CreateIndex
CREATE INDEX "MultilateralSignature_processId_idx" ON "MultilateralSignature"("processId");

-- Como el resto de las tablas (ver 20261018130000_lock_supabase_data_api): solo el BFF (rol dueño, que ignora
-- RLS) accede; la API de datos de Supabase no debe ver filas. Los permisos de anon/authenticated ya están
-- revocados por defecto para tablas nuevas.
ALTER TABLE "MultilateralSignature" ENABLE ROW LEVEL SECURITY;
