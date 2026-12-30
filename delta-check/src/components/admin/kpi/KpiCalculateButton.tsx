"use client";

import { useActionState } from "react";
import { calculateKpiPayout } from "@/actions/kpi.actions";

/** Calcula S, F y el bono de un colaborador en el ciclo — bloqueado mientras falte alguna nota. */
export function KpiCalculateButton({ cycleId, employeeId, pendingRatings }: { cycleId: string; employeeId: string; pendingRatings: number }) {
  const [state, formAction, pending] = useActionState(calculateKpiPayout, null);
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="cycleId" value={cycleId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <span className="text-xs text-muted">{pendingRatings > 0 ? `${pendingRatings} pendientes` : "Completo"}</span>
      <button
        type="submit"
        disabled={pendingRatings > 0 || pending}
        className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-40"
      >
        {pending ? "…" : "Calcular"}
      </button>
      {state?.ok === true && <span className="text-xs text-good">Calculado.</span>}
      {state?.ok === false && <span className="text-xs text-bad">{Object.values(state.errors).flat()[0]}</span>}
    </form>
  );
}
