/**
 * Rango de fechas global del dashboard (pedido de Diego, dic-2026: poder
 * filtrar/manipular todos los KPIs, no solo "Producción por ejecutivo").
 * Independiente de `agent-report.ts` (`ReportMonth`/`parseReportMonth`) a
 * propósito — ese módulo lo sigue usando Back-office con su propio filtro
 * de mes, sin relación con este cambio.
 */

const MONTHS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

export type DashboardRange = { start: Date; end: Date; label: string };

export type DashboardRangePreset = {
  key: string;
  label: string;
  params: { desde?: string; hasta?: string; todo?: string };
};

export const toDateStr = (d: Date) => d.toISOString().slice(0, 10);
const startOfMonth = (year: number, monthIndex: number) => new Date(year, monthIndex, 1);
const monthLabel = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

function isCalendarMonth(range: { start: Date; end: Date }): boolean {
  const expectedEnd = new Date(range.start.getFullYear(), range.start.getMonth() + 1, 1);
  return range.start.getDate() === 1 && range.end.getTime() === expectedEnd.getTime();
}

/** `desde`/`hasta` de la URL — `undefined` si falta o no tiene forma `YYYY-MM-DD`. */
function parseDateParam(value: string | undefined): Date | null {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function thisMonthRange(now: Date): DashboardRange {
  const start = startOfMonth(now.getFullYear(), now.getMonth());
  const end = startOfMonth(now.getFullYear(), now.getMonth() + 1);
  return { start, end, label: monthLabel(start) };
}

/**
 * `todo=1` → sin filtro de fecha (comportamiento de hoy para las tarjetas
 * de abajo); `desde`/`hasta` válidos → ese rango, medio-abierto como el
 * resto del código (`end` = `hasta` + 1 día); si no, el mes calendario
 * actual (mismo default que ya tenía el dashboard).
 */
export function parseDashboardRange(
  params: { desde?: string; hasta?: string; todo?: string },
  now = new Date(),
): DashboardRange {
  if (params.todo === "1") {
    const start = new Date(2000, 0, 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return { start, end, label: "Todo el tiempo" };
  }

  const desde = parseDateParam(params.desde);
  const hasta = parseDateParam(params.hasta);
  if (desde && hasta && desde.getTime() <= hasta.getTime()) {
    const end = new Date(hasta.getFullYear(), hasta.getMonth(), hasta.getDate() + 1);
    const sameDay = desde.toDateString() === hasta.toDateString();
    const label = sameDay
      ? desde.toLocaleDateString("es-EC", { day: "numeric", month: "short", year: "numeric" })
      : `${desde.toLocaleDateString("es-EC", { day: "numeric", month: "short" })} – ${hasta.toLocaleDateString("es-EC", { day: "numeric", month: "short", year: "numeric" })}`;
    return { start: desde, end, label };
  }

  return thisMonthRange(now);
}

/**
 * Período anterior para "vs. período anterior". Si `range` es exactamente
 * un mes calendario, el mes calendario previo exacto (no un corrimiento por
 * cantidad de días — rompería al comparar, p.ej., diciembre de 31 días
 * contra noviembre de 30). Para cualquier otro rango, la misma duración
 * inmediatamente antes de `range.start`.
 */
export function previousEquivalentRange(range: DashboardRange): { start: Date; end: Date } {
  if (isCalendarMonth(range)) {
    const start = startOfMonth(range.start.getFullYear(), range.start.getMonth() - 1);
    return { start, end: range.start };
  }
  const durationMs = range.end.getTime() - range.start.getTime();
  return { start: new Date(range.start.getTime() - durationMs), end: range.start };
}

/** Presets para los botones del filtro — valores ya resueltos a `desde`/`hasta`/`todo` de la URL. */
export function dashboardRangePresets(now = new Date()): DashboardRangePreset[] {
  const thisMonth = thisMonthRange(now);
  const lastMonthStart = startOfMonth(now.getFullYear(), now.getMonth() - 1);
  const last30Start = new Date(now);
  last30Start.setDate(last30Start.getDate() - 29);
  const yearStart = new Date(now.getFullYear(), 0, 1);

  return [
    { key: "este_mes", label: "Este mes", params: { desde: toDateStr(thisMonth.start), hasta: toDateStr(new Date(thisMonth.end.getTime() - 86_400_000)) } },
    { key: "mes_anterior", label: "Mes anterior", params: { desde: toDateStr(lastMonthStart), hasta: toDateStr(new Date(thisMonth.start.getTime() - 86_400_000)) } },
    { key: "ultimos_30", label: "Últimos 30 días", params: { desde: toDateStr(last30Start), hasta: toDateStr(now) } },
    { key: "este_anio", label: "Este año", params: { desde: toDateStr(yearStart), hasta: toDateStr(now) } },
    { key: "todo", label: "Todo el tiempo", params: { todo: "1" } },
  ];
}
