import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { kpiCycle } from "@/db/schema";

export class KpiCycleError extends Error {}

/**
 * Ecuador continental no tiene horario de verano — UTC-5 es fijo todo el
 * año, así que se puede construir la hora de Guayaquil con un offset literal
 * en vez de depender de una librería de zonas horarias.
 */
function guayaquilIso(year: number, month: number, day: number, hour: number, minute: number, second: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}-05:00`;
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** `period` = "YYYY-MM" del mes cuyo día 27 es el corte (ver §6 del documento). */
function cycleCalendar(period: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) throw new KpiCycleError(`Período inválido: ${period}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  return {
    startAt: new Date(guayaquilIso(prevYear, prevMonth, Math.min(28, daysInMonth(prevYear, prevMonth)), 0, 0, 0)),
    cutoffAt: new Date(guayaquilIso(year, month, Math.min(27, daysInMonth(year, month)), 23, 59, 59)),
    surveySendAt: new Date(guayaquilIso(year, month, Math.min(20, daysInMonth(year, month)), 9, 0, 0)),
    payrollMonth: `${nextYear}-${String(nextMonth).padStart(2, "0")}`,
  };
}

type CycleStatus = "ABIERTO" | "ENCUESTA_ENVIADA" | "CORTE_CONGELADO" | "PENDIENTE_REVISION" | "APROBADO" | "NOTIFICADO" | "EXPORTADO";

const NEXT_STATUS: Partial<Record<CycleStatus, CycleStatus>> = {
  ABIERTO: "CORTE_CONGELADO",
  CORTE_CONGELADO: "PENDIENTE_REVISION",
  PENDIENTE_REVISION: "APROBADO",
};

export const kpiCycleService = {
  async list(tx: Db, organizationId: string) {
    return tx.select().from(kpiCycle).where(eq(kpiCycle.organizationId, organizationId)).orderBy(desc(kpiCycle.period));
  },

  async get(tx: Db, organizationId: string, cycleId: string) {
    const [row] = await tx
      .select()
      .from(kpiCycle)
      .where(and(eq(kpiCycle.organizationId, organizationId), eq(kpiCycle.id, cycleId)));
    return row ?? null;
  },

  /** Crea el ciclo del período dado — único por (organización, período), calendario fijo (§6). */
  async create(tx: Db, organizationId: string, period: string) {
    const calendar = cycleCalendar(period);
    const [row] = await tx
      .insert(kpiCycle)
      .values({ organizationId, period, ...calendar })
      .onConflictDoNothing({ target: [kpiCycle.organizationId, kpiCycle.period] })
      .returning();
    if (row) return row;
    const existing = await tx
      .select()
      .from(kpiCycle)
      .where(and(eq(kpiCycle.organizationId, organizationId), eq(kpiCycle.period, period)));
    return existing[0];
  },

  /** Avanza el ciclo al siguiente estado de la cadena (§6) — nunca salta estados. */
  async advance(tx: Db, organizationId: string, cycleId: string) {
    const cycle = await this.get(tx, organizationId, cycleId);
    if (!cycle) throw new KpiCycleError("Ciclo no encontrado");
    const next = NEXT_STATUS[cycle.status as CycleStatus];
    if (!next) throw new KpiCycleError(`El ciclo ya está en estado terminal: ${cycle.status}`);
    const [row] = await tx.update(kpiCycle).set({ status: next }).where(eq(kpiCycle.id, cycleId)).returning();
    return row;
  },
};
