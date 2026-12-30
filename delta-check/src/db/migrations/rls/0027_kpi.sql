-- KPIs y remuneración variable (Fase 1) — ver KPIS-REMUNERACION-VARIABLE.md.
-- Las 8 tablas nuevas son todas 🏢 (organizationId obligatorio), mismo
-- patrón tenant_isolation simple que el resto (ej. 0026_quote_vendors.sql).

ALTER TABLE kpi_employee_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_employee_config FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_employee_config
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_agent_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_agent_assignment FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_agent_assignment
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_plan FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_plan
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_indicator ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_indicator FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_indicator
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_cycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_cycle FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_cycle
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_manual_rating ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_manual_rating FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_manual_rating
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_result ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_result FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_result
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_payout ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_payout FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_payout
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);
