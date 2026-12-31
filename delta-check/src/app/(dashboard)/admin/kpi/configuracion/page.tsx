import { getKpiConfigOverview } from "@/actions/kpi.actions";
import { KpiAssignmentsEditor } from "@/components/admin/kpi/KpiAssignmentsEditor";
import { KpiEmployeeConfigForm } from "@/components/admin/kpi/KpiEmployeeConfigForm";
import { KpiPlanEditor } from "@/components/admin/kpi/KpiPlanEditor";
import { KpiSurveyQuestionsEditor } from "@/components/admin/kpi/KpiSurveyQuestionsEditor";
import { getAccess } from "@/domains/identity/services/rbac.service";

/**
 * KPIs — Configuración (Fase 1). Sueldo/tasa es dato protegido: la página
 * entera requiere `kpi:configure` (ver KPIS-REMUNERACION-VARIABLE.md,
 * decisión de alcance — por eso `info@deltaseguros.com.ec` se degrada a
 * SUPERVISOR en producción, que no tiene este permiso).
 */
export default async function KpiConfiguracionPage() {
  const access = await getAccess();
  if (!access?.permissions.has("kpi:configure")) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <h1 className="text-xl font-bold tracking-tight">Sin acceso</h1>
        <p className="mt-2 text-sm text-muted">Solo un administrador puede configurar KPIs y remuneración variable.</p>
      </main>
    );
  }

  const { employeesWithConfig, freelancers, assignments } = await getKpiConfigOverview();

  return (
    <main className="mx-auto max-w-5xl p-8">
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">KPIs — Configuración</h1>
        <p className="mt-1 text-sm text-muted">
          Sueldo fijo, tasa máxima de bono e indicadores de cada colaborador. Tasas máximas de referencia: Richard
          15%, Amy 15%, Fernando 17%, Jorge 17%.
        </p>
      </header>

      <section className="space-y-6">
        {employeesWithConfig.map(({ employee, config, plan, surveyQuestions }) => (
          <div key={employee.id} className="rounded-xl border border-border bg-surface p-5 shadow-sm">
            <h2 className="text-sm font-semibold">{employee.fullName}</h2>
            <p className="mt-0.5 text-xs text-muted">{employee.email}</p>
            <div className="mt-3">
              <KpiEmployeeConfigForm
                employeeId={employee.id}
                fixedSalaryCents={config?.fixedSalaryCents ?? null}
                bonusRatePercent={config?.bonusRatePercent ?? null}
              />
            </div>
            <div className="mt-4 border-t border-border pt-3">
              <KpiPlanEditor
                employeeId={employee.id}
                indicators={(plan?.indicators ?? []).map((i) => ({
                  code: i.code,
                  label: i.label,
                  weight: i.weight,
                  source: i.source,
                }))}
              />
            </div>
            <div className="mt-4 border-t border-border pt-3">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Preguntas de encuesta (bloque &quot;Atención a freelance&quot;)</h3>
              <KpiSurveyQuestionsEditor employeeId={employee.id} questions={surveyQuestions.map((q) => ({ code: q.code, label: q.label }))} />
            </div>
          </div>
        ))}
        {employeesWithConfig.length === 0 && (
          <p className="text-sm text-muted">No hay usuarios con rol Agente en esta organización todavía.</p>
        )}
      </section>

      <section className="mt-8 rounded-xl border border-border bg-surface p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold">Asignación de freelance</h2>
        <KpiAssignmentsEditor employees={employeesWithConfig.map((e) => e.employee)} freelancers={freelancers} assignments={assignments} />
      </section>
    </main>
  );
}
