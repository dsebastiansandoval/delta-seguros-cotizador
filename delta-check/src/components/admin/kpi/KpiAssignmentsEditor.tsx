"use client";

import { useActionState } from "react";
import { addKpiAssignment, removeKpiAssignment } from "@/actions/kpi.actions";

type Person = { id: string; email: string; fullName: string };
type Assignment = { id: string; employeeId: string; freelanceId: string };

/** Asignación muchos-a-muchos: qué freelance atiende a qué colaborador(es) — § "Encuesta mensual". */
export function KpiAssignmentsEditor({
  employees,
  freelancers,
  assignments,
}: {
  employees: Person[];
  freelancers: Person[];
  assignments: Assignment[];
}) {
  const [, formAction, pending] = useActionState(addKpiAssignment, null);
  const nameOf = (id: string, list: Person[]) => list.find((p) => p.id === id)?.fullName ?? id;

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-border">
        {assignments.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
            <span>
              {nameOf(a.freelanceId, freelancers)} <span className="text-muted">→</span> {nameOf(a.employeeId, employees)}
            </span>
            <form action={removeKpiAssignment}>
              <input type="hidden" name="id" value={a.id} />
              <button type="submit" className="text-xs text-muted hover:text-bad">
                Quitar
              </button>
            </form>
          </li>
        ))}
        {assignments.length === 0 && <li className="py-1.5 text-sm text-muted">Sin asignaciones todavía.</li>}
      </ul>
      <form action={formAction} className="flex flex-wrap items-center gap-2">
        <select name="freelanceId" required className="rounded-md border border-border bg-surface px-2 py-1 text-sm">
          <option value="">Freelance…</option>
          {freelancers.map((f) => (
            <option key={f.id} value={f.id}>
              {f.fullName}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted">atiende a</span>
        <select name="employeeId" required className="rounded-md border border-border bg-surface px-2 py-1 text-sm">
          <option value="">Colaborador…</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.fullName}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={pending}
          className="rounded-md border border-border px-2 py-1 text-xs font-semibold disabled:opacity-60"
        >
          {pending ? "…" : "Asignar"}
        </button>
      </form>
    </div>
  );
}
