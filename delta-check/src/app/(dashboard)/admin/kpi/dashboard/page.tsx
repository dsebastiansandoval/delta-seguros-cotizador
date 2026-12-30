import { getKpiDashboard, getKpiDashboardForCycle } from "@/actions/kpi.actions";
import { KpiApproveButton } from "@/components/admin/kpi/KpiApproveButton";
import { getAccess } from "@/domains/identity/services/rbac.service";
import { formatUSD } from "@/domains/shared/money";

const STATUS_LABEL: Record<string, string> = {
  ABIERTO: "Abierto",
  ENCUESTA_ENVIADA: "Encuesta enviada",
  CORTE_CONGELADO: "Corte congelado",
  PENDIENTE_REVISION: "Pendiente de revisión",
  APROBADO: "Aprobado",
  NOTIFICADO: "Notificado",
  EXPORTADO: "Exportado",
};

/** KPIs — Dashboard gerencial (Fase 1): S, tramo/F y bono por colaborador, piloto con pago simulado. */
export default async function KpiDashboardPage({ searchParams }: { searchParams: Promise<{ cycle?: string }> }) {
  const access = await getAccess();
  if (!access?.permissions.has("kpi:evaluate")) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <h1 className="text-xl font-bold tracking-tight">Sin acceso</h1>
        <p className="mt-2 text-sm text-muted">Solo gerencia puede ver el dashboard de KPIs.</p>
      </main>
    );
  }

  const { cycle: cycleId } = await searchParams;
  const { cycles, employees } = await getKpiDashboard();
  const selectedCycleId = cycleId ?? cycles[0]?.id;
  const data = selectedCycleId ? await getKpiDashboardForCycle(selectedCycleId) : null;
  const nameOf = (id: string) => employees.find((e) => e.id === id)?.fullName ?? id;

  return (
    <main className="mx-auto max-w-5xl p-8">
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">KPIs — Dashboard gerencial</h1>
        <p className="mt-1 text-sm text-muted">
          Piloto de 3 meses: bono <strong>simulado</strong>, no se exporta a nómina todavía.
        </p>
      </header>

      <form method="get" className="mb-6 flex items-center gap-2">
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

      {!data && <p className="text-sm text-muted">Todavía no hay ciclos creados.</p>}

      {data && (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted">
              <th className="py-2">Colaborador</th>
              <th className="py-2 text-right">S</th>
              <th className="py-2 text-right">Tramo F</th>
              <th className="py-2 text-right">Bono máximo</th>
              <th className="py-2 text-right">Bono ganado (simulado)</th>
              <th className="py-2 text-right">Estado</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {data.payouts.map((p) => (
              <tr key={p.id} className="border-b border-border">
                <td className="py-2">{nameOf(p.employeeId)}</td>
                <td className="py-2 text-right tabular-nums">{Number(p.sTotal).toFixed(2)}</td>
                <td className="py-2 text-right tabular-nums">{Number(p.fPercent).toFixed(0)}%</td>
                <td className="py-2 text-right tabular-nums">{formatUSD(p.bonusMaxCents)}</td>
                <td className="py-2 text-right font-semibold tabular-nums">{formatUSD(p.bonusGrossCents)}</td>
                <td className="py-2 text-right text-xs">{p.status === "APROBADO" ? "Aprobado" : "Calculado"}</td>
                <td className="py-2 text-right">
                  {p.status === "CALCULADO" && selectedCycleId && <KpiApproveButton cycleId={selectedCycleId} employeeId={p.employeeId} />}
                </td>
              </tr>
            ))}
            {data.payouts.length === 0 && (
              <tr>
                <td colSpan={7} className="py-4 text-center text-sm text-muted">
                  Todavía no hay bonos calculados para este ciclo.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </main>
  );
}
