-- RLS etapa 3 (ADR-004): políticas de aislamiento por tenant en el resto de las tablas.
--  * Tablas con "tenantId": misma política de la etapa 1 (app.tenant o app.bypass).
--  * Tablas hijas sin "tenantId": la fila es visible si lo es su fila padre (la propia RLS del padre filtra la subconsulta).
--  * TenantMembership y Policy guardan el UUID del tenant: la consulta lo lleva en sus argumentos y app.tenant toma ese valor.
--  * Fuera de RLS, a propósito: "Tenant" (directorio global), "AuditAnchor" (cabeza global de la cadena de auditoría) y
--    "OneTimeLink" (se busca por el hash del token ANTES de conocer el tenant; el token es el secreto).

ALTER TABLE "Case" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Case";
CREATE POLICY tenant_isolation ON "Case"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "Folder" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Folder";
CREATE POLICY tenant_isolation ON "Folder"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "HumanTask" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "HumanTask";
CREATE POLICY tenant_isolation ON "HumanTask"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "OutOfOffice" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "OutOfOffice";
CREATE POLICY tenant_isolation ON "OutOfOffice"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "WorkflowRun" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "WorkflowRun";
CREATE POLICY tenant_isolation ON "WorkflowRun"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "DocumentComment" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "DocumentComment";
CREATE POLICY tenant_isolation ON "DocumentComment"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "UserNotification" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "UserNotification";
CREATE POLICY tenant_isolation ON "UserNotification"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "NotificationOutbox" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "NotificationOutbox";
CREATE POLICY tenant_isolation ON "NotificationOutbox"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "WebhookSubscription" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "WebhookSubscription";
CREATE POLICY tenant_isolation ON "WebhookSubscription"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "ProcessCatalogPreference" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ProcessCatalogPreference";
CREATE POLICY tenant_isolation ON "ProcessCatalogPreference"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "ProcessDefinition" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ProcessDefinition";
CREATE POLICY tenant_isolation ON "ProcessDefinition"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "ProcessAuditEvent" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ProcessAuditEvent";
CREATE POLICY tenant_isolation ON "ProcessAuditEvent"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "ProcessWatcher" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ProcessWatcher";
CREATE POLICY tenant_isolation ON "ProcessWatcher"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "TenantMembership" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "TenantMembership";
CREATE POLICY tenant_isolation ON "TenantMembership"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "Policy" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Policy";
CREATE POLICY tenant_isolation ON "Policy"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "CatalogEntry" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CatalogEntry";
CREATE POLICY tenant_isolation ON "CatalogEntry"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "OnboardingCase" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "OnboardingCase";
CREATE POLICY tenant_isolation ON "OnboardingCase"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "DocumentTemplate" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "DocumentTemplate";
CREATE POLICY tenant_isolation ON "DocumentTemplate"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "LookupTable" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "LookupTable";
CREATE POLICY tenant_isolation ON "LookupTable"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "LookupRow" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "LookupRow";
CREATE POLICY tenant_isolation ON "LookupRow"
  USING ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');

ALTER TABLE "Signer" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Signer";
CREATE POLICY tenant_isolation ON "Signer"
  USING (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "SignatureRequest" p WHERE p."id" = "Signer"."signatureRequestId"))
  WITH CHECK (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "SignatureRequest" p WHERE p."id" = "Signer"."signatureRequestId"));

ALTER TABLE "ConsentAcceptance" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ConsentAcceptance";
CREATE POLICY tenant_isolation ON "ConsentAcceptance"
  USING (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "SignatureRequest" p WHERE p."id" = "ConsentAcceptance"."signatureRequestId"))
  WITH CHECK (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "SignatureRequest" p WHERE p."id" = "ConsentAcceptance"."signatureRequestId"));

ALTER TABLE "SignatureEventTimestamp" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "SignatureEventTimestamp";
CREATE POLICY tenant_isolation ON "SignatureEventTimestamp"
  USING (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "SignatureRequest" p WHERE p."id" = "SignatureEventTimestamp"."signatureRequestId"))
  WITH CHECK (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "SignatureRequest" p WHERE p."id" = "SignatureEventTimestamp"."signatureRequestId"));

ALTER TABLE "WebhookDelivery" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "WebhookDelivery";
CREATE POLICY tenant_isolation ON "WebhookDelivery"
  USING (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "WebhookSubscription" p WHERE p."id" = "WebhookDelivery"."subscriptionId"))
  WITH CHECK (current_setting('app.bypass', true) = 'on' OR EXISTS (SELECT 1 FROM "WebhookSubscription" p WHERE p."id" = "WebhookDelivery"."subscriptionId"));

-- Tablas globales: la migración 20261018130000_lock_supabase_data_api ya les activó RLS SIN política (deniega a todos los
-- roles sujetos a RLS). El rol de la app (prestige_app) necesita acceso; se le da solo a él para que anon/authenticated
-- sigan sin ver nada. Se compara el nombre del rol (no `TO prestige_app`) para no depender de que exista al migrar.
ALTER TABLE "Tenant" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_role_access ON "Tenant";
CREATE POLICY app_role_access ON "Tenant" USING (current_user = 'prestige_app') WITH CHECK (current_user = 'prestige_app');

ALTER TABLE "AuditAnchor" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_role_access ON "AuditAnchor";
CREATE POLICY app_role_access ON "AuditAnchor" USING (current_user = 'prestige_app') WITH CHECK (current_user = 'prestige_app');

ALTER TABLE "OneTimeLink" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_role_access ON "OneTimeLink";
CREATE POLICY app_role_access ON "OneTimeLink" USING (current_user = 'prestige_app') WITH CHECK (current_user = 'prestige_app');
