-- RLS: el catálogo de procesos mezcla filas de cada tenant con filas de la plataforma (tenantId = 'platform').
-- Cualquier tenant puede LEER las de la plataforma; solo se escribe en lo propio (el alta de filas `platform` la hace
-- el arranque, que fija app.tenant = 'platform', o código de sistema).
DROP POLICY IF EXISTS tenant_isolation ON "ProcessDefinition";
CREATE POLICY tenant_isolation ON "ProcessDefinition"
  USING ("tenantId" = current_setting('app.tenant', true) OR "tenantId" = 'platform' OR current_setting('app.bypass', true) = 'on')
  WITH CHECK ("tenantId" = current_setting('app.tenant', true) OR current_setting('app.bypass', true) = 'on');
