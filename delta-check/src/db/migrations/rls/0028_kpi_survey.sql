-- Encuesta mensual a freelance (Fase 2) — ver KPIS-REMUNERACION-VARIABLE.md.
--
-- kpi_survey_question y kpi_survey_substitution son 🏢 normales (solo las
-- toca personal autenticado) — mismo patrón tenant_isolation de siempre.
--
-- kpi_survey_invitation y kpi_survey_response NO llevan política RLS a
-- propósito: el freelance que responde la encuesta no tiene sesión ni
-- organización conocida de antemano (mismo caso que la tabla `users`, que
-- tampoco tiene política RLS, por el mismo motivo — ver
-- findUserByResetToken en password.service.ts). El límite de seguridad ahí
-- es el hash del token, no RLS.

ALTER TABLE kpi_survey_question ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_survey_question FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_survey_question
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

ALTER TABLE kpi_survey_substitution ENABLE ROW LEVEL SECURITY;
ALTER TABLE kpi_survey_substitution FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON kpi_survey_substitution
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);
