"use client";

import { useActionState, useState } from "react";
import { saveSurveyQuestions } from "@/actions/kpi.actions";
import type { ActionResult } from "@/actions/quote.actions";

type Row = { code: string; label: string };

function emptyRow(): Row {
  return { code: "", label: "" };
}

/** Preguntas del bloque de encuesta de un colaborador (§3-4, Fase 2) — redacción final pendiente de Diego, acá se cargan/editan. */
export function KpiSurveyQuestionsEditor({ employeeId, questions }: { employeeId: string; questions: Row[] }) {
  const [rows, setRows] = useState<Row[]>(questions.length > 0 ? questions : [emptyRow()]);
  const [state, formAction, pending] = useActionState(saveSurveyQuestions, null);

  const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="questions" value={JSON.stringify({ employeeId, questions: rows })} />
      <ul className="space-y-1.5">
        {rows.map((row, i) => (
          <li key={i} className="flex items-center gap-2">
            <input
              value={row.code}
              onChange={(e) => update(i, { code: e.target.value })}
              placeholder="código"
              className="w-20 rounded border border-border bg-surface px-1.5 py-0.5 text-xs"
            />
            <input
              value={row.label}
              onChange={(e) => update(i, { label: e.target.value })}
              placeholder="Pregunta de la encuesta"
              className="flex-1 rounded border border-border bg-surface px-1.5 py-0.5 text-xs"
            />
            <button type="button" onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))} className="text-muted hover:text-bad" aria-label="Quitar pregunta">
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setRows((rs) => [...rs, emptyRow()])} className="text-xs font-semibold text-link hover:underline">
          + Pregunta
        </button>
        <button type="submit" disabled={pending} className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-60">
          {pending ? "…" : "Guardar preguntas"}
        </button>
        {state?.ok === true && <span className="text-xs text-good">Guardado.</span>}
        {state?.ok === false && <span className="text-xs text-bad">{Object.values((state as Extract<ActionResult, { ok: false }>).errors).flat()[0]}</span>}
      </div>
    </form>
  );
}
