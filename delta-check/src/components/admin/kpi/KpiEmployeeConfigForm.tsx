"use client";

import { useActionState } from "react";
import { saveEmployeeConfig } from "@/actions/kpi.actions";
import type { ActionResult } from "@/actions/quote.actions";
import { centsToDollars } from "@/domains/shared/money";

function Errors({ state }: { state: ActionResult | null }) {
  if (state?.ok !== false) return null;
  return <p className="text-xs text-bad">{Object.values(state.errors).flat()[0]}</p>;
}

/** Sueldo fijo y tasa máxima de bono de un colaborador — dato protegido, solo visible con `kpi:configure`. */
export function KpiEmployeeConfigForm({
  employeeId,
  fixedSalaryCents,
  bonusRatePercent,
}: {
  employeeId: string;
  fixedSalaryCents: number | null;
  bonusRatePercent: string | null;
}) {
  const [state, formAction, pending] = useActionState(saveEmployeeConfig, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="employeeId" value={employeeId} />
      <label className="flex items-center gap-1 text-xs text-muted">
        Sueldo fijo (USD)
        <input
          name="fixedSalaryDollars"
          type="number"
          step="0.01"
          min="0"
          required
          defaultValue={fixedSalaryCents != null ? centsToDollars(fixedSalaryCents) : ""}
          className="w-28 rounded-md border border-border bg-surface px-2 py-1 text-sm"
        />
      </label>
      <label className="flex items-center gap-1 text-xs text-muted">
        Tasa máxima de bono (%)
        <input
          name="bonusRatePercent"
          type="number"
          step="0.01"
          min="0"
          max="100"
          required
          defaultValue={bonusRatePercent ?? ""}
          className="w-20 rounded-md border border-border bg-surface px-2 py-1 text-sm"
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-60"
      >
        {pending ? "…" : "Guardar"}
      </button>
      {state?.ok === true && <span className="text-xs text-good">Guardado.</span>}
      <Errors state={state} />
    </form>
  );
}
