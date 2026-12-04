"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { dashboardRangePresets, toDateStr } from "@/domains/dashboard/services/date-range";

const WEEKDAYS = ["D", "L", "M", "M", "J", "V", "S"];

type Cell = { date: Date; iso: string } | null;

/**
 * `new Date("YYYY-MM-DD")` se interpreta como medianoche UTC — en una zona
 * horaria negativa (Ecuador, UTC-5) eso cae en el día/mes anterior al leer
 * los componentes en hora local. Se parsea a mano para construir la fecha
 * en hora local, igual que `date-range.ts`.
 */
function parseLocalDate(iso: string | undefined | null, fallback: Date): Date {
  const match = iso?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return fallback;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function monthGrid(year: number, month: number): Cell[] {
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Cell[] = Array.from({ length: firstWeekday }, () => null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    cells.push({ date, iso: toDateStr(date) });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/**
 * Filtro de fecha global del dashboard (pedido de Diego, dic-2026) — vive
 * en la URL (`desde`/`hasta`/`todo`), igual que cualquier otro filtro de la
 * app, para que el link siga siendo compartible; solo el control para
 * armarlo es interactivo (primer componente de cliente de esta página).
 */
export function DateRangeFilter({ desde, hasta, todo }: { desde?: string; hasta?: string; todo?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const presets = useMemo(() => dashboardRangePresets(), []);

  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState<string | null>(desde ?? null);
  const [draftEnd, setDraftEnd] = useState<string | null>(hasta ?? null);
  const initialMonth = parseLocalDate(desde, new Date());
  const [viewYear, setViewYear] = useState(initialMonth.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialMonth.getMonth());

  function navigate(params: { desde?: string; hasta?: string; todo?: string }) {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("desde");
    next.delete("hasta");
    next.delete("todo");
    if (params.todo) next.set("todo", params.todo);
    if (params.desde) next.set("desde", params.desde);
    if (params.hasta) next.set("hasta", params.hasta);
    router.push(`${pathname}?${next.toString()}`);
  }

  function pickDay(iso: string) {
    if (!draftStart || (draftStart && draftEnd)) {
      setDraftStart(iso);
      setDraftEnd(null);
      return;
    }
    if (iso < draftStart) {
      setDraftEnd(draftStart);
      setDraftStart(iso);
    } else {
      setDraftEnd(iso);
    }
  }

  function applyCustomRange() {
    if (!draftStart) return;
    navigate({ desde: draftStart, hasta: draftEnd ?? draftStart });
    setOpen(false);
  }

  function changeMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  const isActivePreset = (preset: (typeof presets)[number]) =>
    preset.params.todo === todo && preset.params.desde === desde && preset.params.hasta === hasta;

  return (
    <div className="relative mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3 shadow-sm">
      {presets.map((preset) => (
        <button
          key={preset.key}
          type="button"
          onClick={() => navigate(preset.params)}
          className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
            isActivePreset(preset) ? "bg-delta-navy text-white" : "bg-background text-muted hover:text-foreground"
          }`}
        >
          {preset.label}
        </button>
      ))}

      <button
        type="button"
        onClick={() => {
          setDraftStart(desde ?? null);
          setDraftEnd(hasta ?? null);
          // `desde` puede haber cambiado por un preset desde que este
          // componente se montó (useState solo corre una vez al montar) —
          // hay que resincronizar el mes visible cada vez que se abre, no
          // solo en el primer render.
          const base = parseLocalDate(desde, new Date());
          setViewYear(base.getFullYear());
          setViewMonth(base.getMonth());
          setOpen((v) => !v);
        }}
        className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground"
      >
        Rango personalizado
      </button>

      {open && (
        <div className="absolute left-0 top-full z-10 mt-2 w-72 rounded-xl border border-border bg-surface p-4 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => changeMonth(-1)} className="px-2 text-sm text-muted hover:text-foreground">
              ←
            </button>
            <p className="text-sm font-semibold">
              {new Date(viewYear, viewMonth, 1).toLocaleDateString("es-EC", { month: "long", year: "numeric" })}
            </p>
            <button type="button" onClick={() => changeMonth(1)} className="px-2 text-sm text-muted hover:text-foreground">
              →
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {WEEKDAYS.map((w, i) => (
              <span key={i} className="text-muted">
                {w}
              </span>
            ))}
            {monthGrid(viewYear, viewMonth).map((cell, i) => {
              if (!cell) return <span key={i} />;
              const inRange = draftStart && draftEnd && cell.iso >= draftStart && cell.iso <= draftEnd;
              const isEdge = cell.iso === draftStart || cell.iso === draftEnd;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => pickDay(cell.iso)}
                  className={`rounded-md py-1 tabular-nums ${
                    isEdge ? "bg-delta-navy text-white" : inRange ? "bg-delta-blue/20" : "hover:bg-background"
                  }`}
                >
                  {cell.date.getDate()}
                </button>
              );
            })}
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-md px-3 py-1 text-xs font-semibold text-muted">
              Cancelar
            </button>
            <button
              type="button"
              onClick={applyCustomRange}
              disabled={!draftStart}
              className="rounded-md bg-delta-navy px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
            >
              Aplicar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
