"use client";

import { useActionState, useState } from "react";
import { addKpiSubstitution } from "@/actions/kpi.actions";
import type { ActionResult } from "@/actions/quote.actions";

/** Nota sustitutiva de Diego cuando un freelance no respondió la encuesta — auditada, nunca se hace pasar por una respuesta real (§3). Un freelance puede evaluar a más de un colaborador, así que la nota pide para cuál. */
export function KpiSubstitutionForm({
  cycleId,
  freelanceId,
  employees,
}: {
  cycleId: string;
  freelanceId: string;
  employees: { id: string; fullName: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(addKpiSubstitution, null);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-semibold text-link hover:underline">
        Sustituir nota
      </button>
    );
  }

  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="cycleId" value={cycleId} />
      <input type="hidden" name="freelanceId" value={freelanceId} />
      <select name="employeeId" required className="rounded border border-border bg-surface px-1.5 py-0.5 text-xs">
        <option value="">Colaborador…</option>
        {employees.map((e) => (
          <option key={e.id} value={e.id}>
            {e.fullName}
          </option>
        ))}
      </select>
      <input name="score" type="number" min="1" max="10" required placeholder="1-10" className="w-16 rounded border border-border bg-surface px-1.5 py-0.5 text-xs" />
      <input name="reason" placeholder="Motivo (opcional)" className="min-w-0 flex-1 rounded border border-border bg-surface px-1.5 py-0.5 text-xs" />
      <button type="submit" disabled={pending} className="rounded border border-border px-2 py-0.5 text-xs font-semibold disabled:opacity-60">
        {pending ? "…" : "Guardar"}
      </button>
      {state?.ok === true && <span className="text-xs text-good">✓</span>}
      {state?.ok === false && <span className="text-xs text-bad">{Object.values((state as Extract<ActionResult, { ok: false }>).errors).flat()[0]}</span>}
    </form>
  );
}
