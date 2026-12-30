"use client";

import { useActionState, useState } from "react";
import { saveEmployeePlan } from "@/actions/kpi.actions";
import type { ActionResult } from "@/actions/quote.actions";

type Row = { code: string; label: string; weight: string; source: "MANUAL" | "SURVEY" | "LEADS" };

const SOURCE_LABEL: Record<Row["source"], string> = {
  MANUAL: "Nota directa (Diego)",
  SURVEY: "Encuesta a freelance",
  LEADS: "Conteo de ventas",
};

function emptyRow(): Row {
  return { code: "", label: "", weight: "", source: "MANUAL" };
}

/**
 * Indicadores (pesos de 0 a 100) de un colaborador — ver
 * KPIS-REMUNERACION-VARIABLE.md §1 por las tablas de Richard/Fernando/
 * Jorge/Amy. Los pesos activos deben sumar 100 — se valida al guardar.
 */
export function KpiPlanEditor({ employeeId, indicators }: { employeeId: string; indicators: Row[] }) {
  const [rows, setRows] = useState<Row[]>(indicators.length > 0 ? indicators : [emptyRow()]);
  const [state, formAction, pending] = useActionState(saveEmployeePlan, null);
  const total = rows.reduce((sum, r) => sum + (Number(r.weight) || 0), 0);

  const update = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="plan" value={JSON.stringify({ employeeId, indicators: rows })} />
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted">
            <th className="w-20 py-1">Código</th>
            <th className="py-1">Indicador</th>
            <th className="w-20 py-1">Peso</th>
            <th className="w-44 py-1">Fuente</th>
            <th className="w-8 py-1" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-border">
              <td className="py-1 pr-1">
                <input
                  value={row.code}
                  onChange={(e) => update(i, { code: e.target.value })}
                  placeholder="R-01"
                  className="w-full rounded border border-border bg-surface px-1.5 py-0.5"
                />
              </td>
              <td className="py-1 pr-1">
                <input
                  value={row.label}
                  onChange={(e) => update(i, { label: e.target.value })}
                  placeholder="Nombre del indicador"
                  className="w-full rounded border border-border bg-surface px-1.5 py-0.5"
                />
              </td>
              <td className="py-1 pr-1">
                <input
                  value={row.weight}
                  onChange={(e) => update(i, { weight: e.target.value })}
                  type="number"
                  step="0.01"
                  className="w-full rounded border border-border bg-surface px-1.5 py-0.5 text-right tabular-nums"
                />
              </td>
              <td className="py-1 pr-1">
                <select
                  value={row.source}
                  onChange={(e) => update(i, { source: e.target.value as Row["source"] })}
                  className="w-full rounded border border-border bg-surface px-1.5 py-0.5"
                >
                  {(Object.keys(SOURCE_LABEL) as Row["source"][]).map((s) => (
                    <option key={s} value={s}>
                      {SOURCE_LABEL[s]}
                    </option>
                  ))}
                </select>
              </td>
              <td className="py-1 text-center">
                <button
                  type="button"
                  onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))}
                  className="text-muted hover:text-bad"
                  aria-label="Quitar indicador"
                >
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => setRows((rs) => [...rs, emptyRow()])} className="text-xs font-semibold text-link hover:underline">
          + Indicador
        </button>
        <span className={`text-xs ${Math.abs(total - 100) < 0.01 ? "text-good" : "text-bad"}`}>Suma de pesos: {total}</span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-60"
        >
          {pending ? "…" : "Guardar plan"}
        </button>
        {state?.ok === true && <span className="text-xs text-good">Guardado.</span>}
        {state?.ok === false && <span className="text-xs text-bad">{Object.values((state as Extract<ActionResult, { ok: false }>).errors).flat()[0]}</span>}
      </div>
    </form>
  );
}
