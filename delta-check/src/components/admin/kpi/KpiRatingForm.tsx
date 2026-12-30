"use client";

import { useActionState } from "react";
import { saveKpiRating } from "@/actions/kpi.actions";
import type { ActionResult } from "@/actions/quote.actions";

/** Nota 1-10 de un indicador en un ciclo — "última versión gana", nunca 0 por defecto (nota faltante = pendiente). */
export function KpiRatingForm({
  cycleId,
  employeeId,
  indicatorId,
  score,
  comment,
}: {
  cycleId: string;
  employeeId: string;
  indicatorId: string;
  score: number | null;
  comment: string | null;
}) {
  const [state, formAction, pending] = useActionState(saveKpiRating, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="cycleId" value={cycleId} />
      <input type="hidden" name="employeeId" value={employeeId} />
      <input type="hidden" name="indicatorId" value={indicatorId} />
      <input
        name="score"
        type="number"
        min="1"
        max="10"
        required
        defaultValue={score ?? ""}
        placeholder="1-10"
        className="w-16 rounded border border-border bg-surface px-1.5 py-0.5 text-sm tabular-nums"
      />
      <input
        name="comment"
        defaultValue={comment ?? ""}
        placeholder="Comentario (opcional)"
        className="min-w-0 flex-1 rounded border border-border bg-surface px-1.5 py-0.5 text-sm"
      />
      <button type="submit" disabled={pending} className="rounded border border-border px-2 py-0.5 text-xs font-semibold disabled:opacity-60">
        {pending ? "…" : "Guardar"}
      </button>
      {state?.ok === true && <span className="text-xs text-good">✓</span>}
      {state?.ok === false && <span className="text-xs text-bad">{Object.values((state as Extract<ActionResult, { ok: false }>).errors).flat()[0]}</span>}
    </form>
  );
}
