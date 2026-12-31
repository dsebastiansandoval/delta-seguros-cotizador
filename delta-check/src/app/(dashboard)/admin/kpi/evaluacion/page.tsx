import { advanceKpiCycle, getKpiDashboard, getKpiEvaluationOverview, getKpiSurveyInvitations } from "@/actions/kpi.actions";
import { KpiCalculateButton } from "@/components/admin/kpi/KpiCalculateButton";
import { KpiCreateCycleForm } from "@/components/admin/kpi/KpiCreateCycleForm";
import { KpiRatingForm } from "@/components/admin/kpi/KpiRatingForm";
import { KpiSubstitutionForm } from "@/components/admin/kpi/KpiSubstitutionForm";
import { getAccess } from "@/domains/identity/services/rbac.service";

const STATUS_LABEL: Record<string, string> = {
  ABIERTO: "Abierto",
  ENCUESTA_ENVIADA: "Encuesta enviada",
  CORTE_CONGELADO: "Corte congelado",
  PENDIENTE_REVISION: "Pendiente de revisión",
  APROBADO: "Aprobado",
  NOTIFICADO: "Notificado",
  EXPORTADO: "Exportado",
};

const NEXT_LABEL: Record<string, string> = {
  ABIERTO: "Cerrar corte",
  CORTE_CONGELADO: "Pasar a revisión",
  PENDIENTE_REVISION: "Aprobar ciclo",
};

const INVITATION_STATUS_LABEL: Record<string, string> = {
  PENDIENTE: "Pendiente de envío",
  ENVIADA: "Enviada",
  RESPONDIDA: "Respondida",
  SUSTITUIDA: "Sustituida por Diego",
  EXPIRADA: "Vencida",
};

/**
 * KPIs — Evaluación mensual: las notas gerenciales de Diego, una por
 * indicador. El indicador de encuesta (Fase 2) se resuelve solo con las
 * respuestas de los freelance o una sustitución — ya no admite nota manual.
 */
export default async function KpiEvaluacionPage({ searchParams }: { searchParams: Promise<{ cycle?: string }> }) {
  const access = await getAccess();
  if (!access?.permissions.has("kpi:evaluate")) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <h1 className="text-xl font-bold tracking-tight">Sin acceso</h1>
        <p className="mt-2 text-sm text-muted">Solo gerencia puede evaluar KPIs.</p>
      </main>
    );
  }

  const { cycle: cycleId } = await searchParams;
  const { cycles } = await getKpiDashboard();
  const selectedCycleId = cycleId ?? cycles[0]?.id;
  const overview = selectedCycleId ? await getKpiEvaluationOverview(selectedCycleId) : null;
  const invitations = overview ? await getKpiSurveyInvitations(overview.cycle.id) : [];
  const surveyEmployees = overview
    ? overview.ratingsByEmployee.filter(({ ratings }) => ratings.some((r) => r.indicator.source === "SURVEY")).map(({ employee }) => employee)
    : [];

  return (
    <main className="mx-auto max-w-5xl p-8">
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">KPIs — Evaluación mensual</h1>
        <p className="mt-1 text-sm text-muted">Nota faltante = pendiente, nunca 0. Corte único día 27, 23:59 (America/Guayaquil).</p>
      </header>

      <section className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-4">
        <form method="get" className="flex items-center gap-2">
          <select name="cycle" defaultValue={selectedCycleId} className="rounded-md border border-border bg-surface px-2 py-1 text-sm">
            {cycles.map((c) => (
              <option key={c.id} value={c.id}>
                {c.period} — {STATUS_LABEL[c.status]}
              </option>
            ))}
          </select>
          <button type="submit" className="rounded-md border border-border px-2 py-1 text-xs font-semibold">
            Ver
          </button>
        </form>
        <KpiCreateCycleForm />
        {overview?.cycle && NEXT_LABEL[overview.cycle.status] && (
          <form action={advanceKpiCycle}>
            <input type="hidden" name="cycleId" value={overview.cycle.id} />
            <button type="submit" className="rounded-md border border-border px-2 py-1 text-xs font-semibold">
              {NEXT_LABEL[overview.cycle.status]}
            </button>
          </form>
        )}
      </section>

      {!overview && <p className="text-sm text-muted">Crea un ciclo para empezar a evaluar.</p>}

      {overview && (
        <section className="space-y-6">
          {overview.ratingsByEmployee.map(({ employee, ratings }) => {
            const pending = ratings.filter((r) => r.resolvedNote == null).length;
            return (
              <div key={employee.id} className="rounded-xl border border-border bg-surface p-5 shadow-sm">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">{employee.fullName}</h2>
                  <KpiCalculateButton cycleId={overview.cycle.id} employeeId={employee.id} pendingRatings={pending} />
                </div>
                <ul className="mt-3 divide-y divide-border">
                  {ratings.map(({ indicator, rating, resolvedNote }) => (
                    <li key={indicator.id} className="flex flex-wrap items-center gap-2 py-2">
                      <span className="w-48 shrink-0 text-xs">
                        <span className="font-mono text-muted">{indicator.code}</span> {indicator.label}
                      </span>
                      {indicator.source === "SURVEY" ? (
                        <span className="text-xs">
                          {resolvedNote != null ? (
                            <span className="font-semibold">{resolvedNote.toFixed(1)} / 10</span>
                          ) : (
                            <span className="text-muted">Pendiente — ver invitaciones de encuesta abajo</span>
                          )}
                        </span>
                      ) : (
                        <KpiRatingForm
                          cycleId={overview.cycle.id}
                          employeeId={employee.id}
                          indicatorId={indicator.id}
                          score={rating?.score ?? null}
                          comment={rating?.comment ?? null}
                        />
                      )}
                    </li>
                  ))}
                  {ratings.length === 0 && <li className="py-2 text-sm text-muted">Este colaborador no tiene un plan de indicadores configurado.</li>}
                </ul>
              </div>
            );
          })}
        </section>
      )}

      {overview && surveyEmployees.length > 0 && (
        <section className="mt-6 rounded-xl border border-border bg-surface p-5 shadow-sm">
          <h2 className="text-sm font-semibold">Invitaciones de encuesta del ciclo</h2>
          <p className="mt-1 text-xs text-muted">Un freelance sin respuesta puede sustituirse con una nota de Diego, indicando para cuál colaborador.</p>
          <table className="mt-3 w-full text-left text-xs">
            <thead>
              <tr className="text-muted">
                <th className="py-1 pr-2 font-medium">Freelance</th>
                <th className="py-1 pr-2 font-medium">Correo</th>
                <th className="py-1 pr-2 font-medium">Estado</th>
                <th className="py-1 font-medium">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {invitations.map(({ invitation, freelance }) => (
                <tr key={invitation.id}>
                  <td className="py-1.5 pr-2">{freelance.fullName}</td>
                  <td className="py-1.5 pr-2 text-muted">{freelance.email}</td>
                  <td className="py-1.5 pr-2">{INVITATION_STATUS_LABEL[invitation.status]}</td>
                  <td className="py-1.5">
                    {invitation.status !== "RESPONDIDA" && (
                      <KpiSubstitutionForm cycleId={overview.cycle.id} freelanceId={freelance.id} employees={surveyEmployees} />
                    )}
                  </td>
                </tr>
              ))}
              {invitations.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-2 text-muted">
                    Todavía no se enviaron invitaciones para este ciclo.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
