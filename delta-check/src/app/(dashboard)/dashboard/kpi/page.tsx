import { getMyKpiResult, listMyKpiCycles } from "@/actions/kpi.actions";
import { getAccess } from "@/domains/identity/services/rbac.service";
import { formatUSD } from "@/domains/shared/money";

/** "Mis resultados" — un colaborador (`AGENTE`) ve solo su propio bono aprobado, nunca el de un compañero ni respuestas de freelance. */
export default async function MisKpiPage({ searchParams }: { searchParams: Promise<{ cycle?: string }> }) {
  const access = await getAccess();
  if (!access?.permissions.has("kpi:read_own")) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <h1 className="text-xl font-bold tracking-tight">Sin acceso</h1>
        <p className="mt-2 text-sm text-muted">Esta sección es para colaboradores evaluados en KPIs y remuneración variable.</p>
      </main>
    );
  }

  const { cycle: cycleId } = await searchParams;
  const cycles = await listMyKpiCycles();
  const selectedCycleId = cycleId ?? cycles[0]?.id;
  const result = selectedCycleId ? await getMyKpiResult(selectedCycleId) : null;

  return (
    <main className="mx-auto max-w-3xl p-8">
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">Mis resultados</h1>
        <p className="mt-1 text-sm text-muted">Piloto: bono simulado, no es un pago real todavía.</p>
      </header>

      <form method="get" className="mb-6 flex items-center gap-2">
        <select name="cycle" defaultValue={selectedCycleId} className="rounded-md border border-border bg-surface px-2 py-1 text-sm">
          {cycles.map((c) => (
            <option key={c.id} value={c.id}>
              {c.period}
            </option>
          ))}
        </select>
        <button type="submit" className="rounded-md border border-border px-2 py-1 text-xs font-semibold">
          Ver
        </button>
      </form>

      {!result && <p className="text-sm text-muted">Todavía no hay un resultado aprobado para este ciclo.</p>}

      {result && (
        <>
          <div className="mb-6 rounded-xl border border-border bg-surface p-5 shadow-sm">
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted">Puntuación (S)</dt>
                <dd className="text-lg font-semibold tabular-nums">{Number(result.payout.sTotal).toFixed(2)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Factor</dt>
                <dd className="text-lg font-semibold tabular-nums">{Number(result.payout.fPercent).toFixed(0)}%</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Bono máximo</dt>
                <dd className="text-lg font-semibold tabular-nums">{formatUSD(result.payout.bonusMaxCents)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Bono ganado</dt>
                <dd className="text-lg font-semibold tabular-nums">{formatUSD(result.payout.bonusGrossCents)}</dd>
              </div>
            </dl>
          </div>

          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2">Indicador</th>
                <th className="py-2 text-right">Nota</th>
                <th className="py-2 text-right">Peso</th>
                <th className="py-2 text-right">Puntos</th>
              </tr>
            </thead>
            <tbody>
              {result.results.map(({ result: r, indicator }) => (
                <tr key={r.id} className="border-b border-border">
                  <td className="py-2">
                    <span className="font-mono text-xs text-muted">{indicator.code}</span> {indicator.label}
                  </td>
                  <td className="py-2 text-right tabular-nums">{Number(r.rawNote).toFixed(0)}</td>
                  <td className="py-2 text-right tabular-nums">{Number(r.weight).toFixed(0)}</td>
                  <td className="py-2 text-right tabular-nums">{Number(r.weightedPoints).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </main>
  );
}
