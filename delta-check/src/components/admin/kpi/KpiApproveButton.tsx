"use client";

import { useActionState } from "react";
import { approveKpiPayout } from "@/actions/kpi.actions";

/** Aprueba un bono ya calculado — requiere `status: "CALCULADO"`, nunca uno sin recalcular. */
export function KpiApproveButton({ cycleId, employeeId }: { cycleId: string; employeeId: string }) {
  const [state, formAction, pending] = useActionState(approveKpiPayout, null);
  return (
    <form action={formAction} className="flex items-center justify-end gap-2">
      <input type="hidden" name="cycleId" value={cycleId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <button type="submit" disabled={pending} className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-60">
        {pending ? "…" : "Aprobar"}
      </button>
      {state?.ok === false && <span className="text-xs text-bad">{Object.values(state.errors).flat()[0]}</span>}
    </form>
  );
}
