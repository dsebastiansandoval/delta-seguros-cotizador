import { advanceKpiCycle, getKpiDashboard, getKpiEvaluationOverview } from "@/actions/kpi.actions";
import { KpiCalculateButton } from "@/components/admin/kpi/KpiCalculateButton";
import { KpiCreateCycleForm } from "@/components/admin/kpi/KpiCreateCycleForm";
import { KpiRatingForm } from "@/components/admin/kpi/KpiRatingForm";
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

/**
 * KPIs — Evaluación mensual (Fase 1): las notas gerenciales de Diego, una
 * por indicador. En Fase 1 también se digitan acá (a mano) las notas de
 * encuesta/leads — automatización pendiente de Fase 2.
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
            const pending = ratings.filter((r) => !r.rating).length;
            return (
              <div key={employee.id} className="rounded-xl border border-border bg-surface p-5 shadow-sm">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">{employee.fullName}</h2>
                  <KpiCalculateButton cycleId={overview.cycle.id} employeeId={employee.id} pendingRatings={pending} />
                </div>
                <ul className="mt-3 divide-y divide-border">
                  {ratings.map(({ indicator, rating }) => (
                    <li key={indicator.id} className="flex flex-wrap items-center gap-2 py-2">
                      <span className="w-48 shrink-0 text-xs">
                        <span className="font-mono text-muted">{indicator.code}</span> {indicator.label}
                      </span>
                      <KpiRatingForm
                        cycleId={overview.cycle.id}
                        employeeId={employee.id}
                        indicatorId={indicator.id}
                        score={rating?.score ?? null}
                        comment={rating?.comment ?? null}
                      />
                    </li>
                  ))}
                  {ratings.length === 0 && <li className="py-2 text-sm text-muted">Este colaborador no tiene un plan de indicadores configurado.</li>}
                </ul>
              </div>
            );
          })}
        </section>
      )}
    </main>
  );
}
