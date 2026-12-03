-- RLS etapa 1 (ADR-004): políticas de aislamiento por tenant en las tablas del dominio de firma.
-- La política deja pasar la fila si su tenantId es el de la transacción (app.tenant) o si es código de sistema
-- (app.bypass='on', solo dentro de runAsSystem). Sin tenant fijado no se ve ni se escribe nada (falla cerrado).
-- Aplican al rol de la app (prisma/rls/app-role.sql), que no es dueño de las tablas; el dueño (migraciones) las ignora.

ALTER TABLE "Document" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Document";
CREATE POLICY tenant_isolation ON "Document"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "SignatureRequest" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignatureRequest";
CREATE POLICY tenant_isolation ON "SignatureRequest"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "SignatureField" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignatureField";
CREATE POLICY tenant_isolation ON "SignatureField"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "EvidenceManifest" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "EvidenceManifest";
CREATE POLICY tenant_isolation ON "EvidenceManifest"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "MultilateralSignature" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "MultilateralSignature";
CREATE POLICY tenant_isolation ON "MultilateralSignature"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "PasskeyCredential" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "PasskeyCredential";
CREATE POLICY tenant_isolation ON "PasskeyCredential"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "PasskeyAssertion" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "PasskeyAssertion";
CREATE POLICY tenant_isolation ON "PasskeyAssertion"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "PasskeyRegistrationChallenge" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "PasskeyRegistrationChallenge";
CREATE POLICY tenant_isolation ON "PasskeyRegistrationChallenge"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "EnvelopeTemplate" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "EnvelopeTemplate";
CREATE POLICY tenant_isolation ON "EnvelopeTemplate"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');
