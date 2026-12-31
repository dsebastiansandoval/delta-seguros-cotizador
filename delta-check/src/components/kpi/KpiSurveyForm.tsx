"use client";

import { useActionState, useState } from "react";
import { submitKpiSurveyResponses } from "@/actions/kpi-survey.actions";
import type { ActionResult } from "@/actions/quote.actions";

type Question = { id: string; code: string; label: string };
type Block = { employeeId: string; employeeName: string; questions: Question[] };
type Answer = { score: string; noApplicable: boolean };

/** Formulario público de la encuesta mensual de KPIs (sin sesión) — un bloque por colaborador asignado, 1-10 o "No aplica" por pregunta. */
export function KpiSurveyForm({ token, blocks }: { token: string; blocks: Block[] }) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [state, formAction, pending] = useActionState(submitKpiSurveyResponses, null);

  const setAnswer = (questionId: string, patch: Partial<Answer>) =>
    setAnswers((prev) => ({ ...prev, [questionId]: { score: prev[questionId]?.score ?? "", noApplicable: prev[questionId]?.noApplicable ?? false, ...patch } }));

  const payload = blocks.flatMap((b) => b.questions).map((q) => ({
    questionId: q.id,
    score: answers[q.id]?.noApplicable ? undefined : Number(answers[q.id]?.score) || undefined,
    noApplicable: answers[q.id]?.noApplicable ?? false,
  }));

  if (state?.ok === true) {
    return <p className="text-sm text-good">¡Gracias! Registramos tus respuestas.</p>;
  }

  return (
    <form action={formAction} className="space-y-8">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="answers" value={JSON.stringify(payload)} />

      {blocks.map((block) => (
        <section key={block.employeeId} className="rounded-xl border border-border bg-surface p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold">{block.employeeName}</h2>
          <ul className="space-y-3">
            {block.questions.map((q) => (
              <li key={q.id} className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm">{q.label}</span>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    min="1"
                    max="10"
                    disabled={answers[q.id]?.noApplicable}
                    value={answers[q.id]?.score ?? ""}
                    onChange={(e) => setAnswer(q.id, { score: e.target.value })}
                    className="w-16 rounded border border-border bg-background px-2 py-1 text-sm disabled:opacity-40"
                    placeholder="1-10"
                  />
                  <label className="flex items-center gap-1 text-xs text-muted">
                    <input
                      type="checkbox"
                      checked={answers[q.id]?.noApplicable ?? false}
                      onChange={(e) => setAnswer(q.id, { noApplicable: e.target.checked, score: "" })}
                    />
                    No aplica
                  </label>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <button type="submit" disabled={pending} className="rounded-lg bg-delta-navy px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
        {pending ? "Enviando…" : "Enviar respuestas"}
      </button>
      {state?.ok === false && <p className="text-sm text-bad">{Object.values((state as Extract<ActionResult, { ok: false }>).errors).flat()[0]}</p>}
    </form>
  );
}
