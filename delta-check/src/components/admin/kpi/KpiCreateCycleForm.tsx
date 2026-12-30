"use client";

import { useActionState } from "react";
import { createKpiCycle } from "@/actions/kpi.actions";

/** Crea el ciclo del período dado ("YYYY-MM") — único por organización y período. */
export function KpiCreateCycleForm() {
  const [state, formAction, pending] = useActionState(createKpiCycle, null);
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input name="period" placeholder="2027-01" pattern="\d{4}-\d{2}" required className="w-24 rounded-md border border-border bg-surface px-2 py-1 text-sm" />
      <button type="submit" disabled={pending} className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-60">
        {pending ? "…" : "+ Nuevo ciclo"}
      </button>
      {state?.ok === false && <span className="text-xs text-bad">{Object.values(state.errors).flat()[0]}</span>}
    </form>
  );
}
