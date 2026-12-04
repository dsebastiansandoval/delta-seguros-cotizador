import { getAgentReport, getDashboardSummary } from "@/actions/dashboard.actions";
import { getAccess } from "@/domains/identity/services/rbac.service";
import { formatUSD } from "@/domains/shared/money";
import { DateRangeFilter } from "@/components/dashboard/DateRangeFilter";
import { parseDashboardRange, type DashboardRange } from "@/domains/dashboard/services/date-range";

/**
 * Bloque inicial del dashboard — mockup: `.kpi-row`/`.kpi`
 * (Cotizador-Delta-MVP-visual.html, ARCHITECTURE.md §26). Mismas 4
 * métricas que la maqueta, con números reales de `dashboardService`
 * en vez de los datos de ejemplo del mockup — `delta` es `null` cuando
 * no hay mes anterior contra qué comparar (nunca se fabrica un "0%").
 */
function Kpi({ label, value, delta }: { label: string; value: string; delta?: { percent: number | null; note: string } }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1.5 text-2xl font-bold tabular-nums tracking-tight">{value}</p>
      {delta && (
        <p className={`mt-1.5 text-xs font-semibold ${delta.percent == null ? "text-muted" : delta.percent >= 0 ? "text-good" : "text-bad"}`}>
          {delta.percent == null ? delta.note : `${delta.percent >= 0 ? "↑" : "↓"} ${Math.abs(delta.percent)}% ${delta.note}`}
        </p>
      )}
    </div>
  );
}

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-2 text-2xl font-bold tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
    </div>
  );
}

function Breakdown({ title, rows }: { title: string; rows: Array<{ label: string; value: number }> }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-sm">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted">{title}</p>
      <div className="flex flex-col gap-2">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-3 text-sm">
            <span className="w-32 shrink-0 text-muted">{r.label}</span>
            <div className="h-2 flex-1 rounded-full bg-background">
              <div
                className="h-2 rounded-full bg-delta-blue"
                style={{ width: `${(r.value / max) * 100}%` }}
              />
            </div>
            <span className="w-8 shrink-0 text-right font-semibold tabular-nums">{r.value}</span>
          </div>
        ))}
        {rows.length === 0 && <p className="text-sm text-muted">Sin datos todavía.</p>}
      </div>
    </div>
  );
}

const RISK_HEADER = { AUTOS: "Vehículos", SALUD: "Grupos" } as const;

/**
 * Producción por ejecutivo (BASE VEHICULOS por EJECUTIVO y MES) — usa el
 * mismo rango de fecha global del dashboard (pedido de Diego, dic-2026);
 * solo conserva su propio filtro de ramo, por GET para poder compartir el
 * link (`desde`/`hasta`/`todo` van como hidden para no perderse al cambiar
 * de ramo).
 */
async function AgentReport({
  desde,
  hasta,
  todo,
  ramo,
  branches,
}: {
  desde?: string;
  hasta?: string;
  todo?: string;
  ramo?: string;
  branches: Set<"AUTOS" | "SALUD">;
}) {
  const report = await getAgentReport({ desde, hasta, todo, ramo });
  const pct = (rate: number) => `${(rate * 100).toFixed(0)}%`;

  return (
    <section className="mb-6 rounded-xl border border-border bg-surface shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
          Producción por ejecutivo · {report.range.label}
        </h2>
        <form method="get" className="flex items-center gap-2 text-sm">
          {desde && <input type="hidden" name="desde" value={desde} />}
          {hasta && <input type="hidden" name="hasta" value={hasta} />}
          {todo && <input type="hidden" name="todo" value={todo} />}
          <select
            name="ramo"
            defaultValue={report.branch ?? ""}
            aria-label="Ramo"
            className="rounded-md border border-border bg-surface px-2 py-1"
          >
            <option value="">Todos los ramos</option>
            {branches.has("AUTOS") && <option value="AUTOS">Autos</option>}
            {branches.has("SALUD") && <option value="SALUD">Salud AM</option>}
          </select>
          <button type="submit" className="rounded-md bg-delta-navy px-3 py-1 text-xs font-semibold text-white">
            Ver
          </button>
        </form>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
              <th className="px-5 py-2">Ejecutivo</th>
              <th className="px-5 py-2 text-right">Cotizaciones</th>
              <th className="px-5 py-2 text-right">{report.branch ? RISK_HEADER[report.branch] : "Riesgos"}</th>
              <th className="px-5 py-2 text-right">Pólizas</th>
              <th className="px-5 py-2 text-right">Conversión</th>
              <th className="px-5 py-2 text-right">Prima emitida</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.agentId} className="border-b border-border last:border-0">
                <td className="px-5 py-2">{r.agentName}</td>
                <td className="px-5 py-2 text-right tabular-nums">{r.quotes}</td>
                <td className="px-5 py-2 text-right tabular-nums">{r.risks}</td>
                <td className="px-5 py-2 text-right tabular-nums">{r.policies}</td>
                <td className="px-5 py-2 text-right tabular-nums">{pct(r.conversionRate)}</td>
                <td className="px-5 py-2 text-right tabular-nums">{formatUSD(r.premiumCents)}</td>
              </tr>
            ))}
            {report.rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-5 py-6 text-center text-muted">
                  Sin cotizaciones en {report.range.label}.
                </td>
              </tr>
            ) : (
              <tr className="border-t border-border font-semibold">
                <td className="px-5 py-2">Total</td>
                <td className="px-5 py-2 text-right tabular-nums">{report.totals.quotes}</td>
                <td className="px-5 py-2 text-right tabular-nums">{report.totals.risks}</td>
                <td className="px-5 py-2 text-right tabular-nums">{report.totals.policies}</td>
                <td className="px-5 py-2 text-right tabular-nums">{pct(report.totals.conversionRate)}</td>
                <td className="px-5 py-2 text-right tabular-nums">{formatUSD(report.totals.premiumCents)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border px-5 py-2 text-xs text-muted">
        Solo cotizaciones enviadas (los borradores no cuentan). Pólizas y prima de las cotizaciones hechas en el rango
        elegido, aunque se hayan emitido después.
      </p>
    </section>
  );
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string; todo?: string; ramo?: string }>;
}) {
  const { desde, hasta, todo, ramo } = await searchParams;
  const range: DashboardRange = parseDashboardRange({ desde, hasta, todo });
  const access = await getAccess();
  const branches = access?.branches ?? new Set<"AUTOS" | "SALUD">();

  // El dashboard agregado (cotizaciones/pólizas/producción de TODOS los
  // agentes) requiere quote:read_all — Admin/Supervisor. Agente/Freelance
  // no lo tienen (ven solo lo suyo, en "Mis cotizaciones"): antes esto
  // tiraba un ForbiddenError sin manejar y rompía la primera pantalla que
  // ve cualquiera al entrar. Mientras no exista una versión personal de
  // este tablero, se les muestra un landing simple en vez de la agregada.
  const canSeeAggregate = access?.permissions.has("quote:read_all") ?? false;

  if (!canSeeAggregate) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <h1 className="text-xl font-bold tracking-tight">Dashboard</h1>
        <p className="mt-2 text-sm text-muted">
          El resumen agregado de toda la organización lo ven Administrador y Supervisor. Para ver o cargar tus
          propias cotizaciones:
        </p>
        <div className="mt-4 flex flex-col gap-2">
          {branches.has("AUTOS") && (
            <a href="/cotizar/autos" className="font-semibold text-link underline">
              Autos — mis cotizaciones
            </a>
          )}
          {branches.has("SALUD") && (
            <a href="/cotizar/salud" className="font-semibold text-link underline">
              Salud AM — mis cotizaciones
            </a>
          )}
        </div>
      </main>
    );
  }

  const summary = await getDashboardSummary({ desde, hasta, todo });

  if (!summary) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <h1 className="text-xl font-bold tracking-tight">Dashboard</h1>
        <p className="mt-2 text-sm text-muted">No tienes ningún ramo habilitado.</p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl p-8">
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">Dashboard</h1>
        <p className="mt-1 text-sm text-muted">Métricas</p>
      </header>

      <DateRangeFilter desde={desde} hasta={hasta} todo={todo} />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label={`Cotizaciones · ${range.label}`}
          value={String(summary.monthly.quotes.total)}
          delta={{ percent: summary.monthly.quotes.deltaPercent, note: "vs. período anterior" }}
        />
        <Kpi
          label={`Pólizas nuevas · ${range.label}`}
          value={String(summary.monthly.policiesNuevas.total)}
          delta={{ percent: summary.monthly.policiesNuevas.deltaPercent, note: "vs. período anterior" }}
        />
        <Kpi
          label={`Renovaciones emitidas · ${range.label}`}
          value={String(summary.monthly.policiesRenovaciones.total)}
          delta={{ percent: summary.monthly.policiesRenovaciones.deltaPercent, note: "vs. período anterior" }}
        />
        <Kpi
          label="Renovaciones pendientes"
          value={String(summary.monthly.renovacionesProximas30Dias)}
          delta={{ percent: null, note: "próximos 30 días (fijo, no sigue el filtro de fecha)" }}
        />
      </div>

      <AgentReport desde={desde} hasta={hasta} todo={todo} ramo={ramo} branches={branches} />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card label="Cotizaciones" value={String(summary.quotes.total)} />
        <Card
          label="Conversión a póliza"
          value={`${(summary.conversion.rate * 100).toFixed(1)}%`}
          sub={`${summary.conversion.policiesEmitidas} de ${summary.conversion.quotesTotal} cotizaciones`}
        />
        <Card label="Valor total de siniestros" value={formatUSD(summary.siniestros.valorTotalCents)} />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Breakdown
          title="Cotizaciones por estado"
          rows={summary.quotes.byStatus.map((r) => ({ label: r.status, value: r.total }))}
        />
        <Breakdown
          title="Cotizaciones por ramo"
          rows={summary.quotes.byBranch.map((r) => ({ label: r.branch, value: r.total }))}
        />
        <Breakdown
          title="Siniestros por estado"
          rows={summary.siniestros.byStatus.map((r) => ({ label: r.status, value: r.total }))}
        />
      </div>
    </main>
  );
}
