import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { kpiIndicator, kpiManualRating, kpiPayout, kpiResult } from "@/db/schema";
import { bonusFactorPercentForScore, bonusGrossCents, bonusMaxCents, pointsForIndicator, sumPoints } from "./kpi-calculation.service";
import { kpiConfigService } from "./kpi-config.service";

export class KpiPayoutError extends Error {}

/**
 * Notas manuales, cálculo de resultados y bono por ciclo (Fase 1) — ver
 * KPIS-REMUNERACION-VARIABLE.md §3-6. En Fase 1, Diego digita a mano
 * también las notas de encuesta/leads (sourceSnapshot deja constancia del
 * origen real, no se falsea como si fuera una nota directa).
 */
export const kpiPayoutService = {
  /** Notas de un colaborador en un ciclo, por indicador (incluye indicadores sin nota todavía). */
  async listRatings(tx: Db, employeeId: string, cycleId: string) {
    const active = await kpiConfigService.getActivePlan(tx, employeeId);
    if (!active) return [];
    const ratings = await tx
      .select()
      .from(kpiManualRating)
      .where(eq(kpiManualRating.cycleId, cycleId));
    const byIndicator = new Map(ratings.map((r) => [r.indicatorId, r]));
    return active.indicators.map((indicator) => ({
      indicator,
      rating: byIndicator.get(indicator.id) ?? null,
    }));
  },

  /** Guarda (o actualiza) la nota de un indicador — "última versión gana", `revision` se incrementa en vez de insertar una fila nueva. */
  async saveRating(
    tx: Db,
    organizationId: string,
    input: { cycleId: string; employeeId: string; indicatorId: string; authorUserId: string; score: number; comment?: string },
  ) {
    if (input.score < 1 || input.score > 10) throw new KpiPayoutError("La nota debe estar entre 1 y 10");
    const [row] = await tx
      .insert(kpiManualRating)
      .values({
        organizationId,
        cycleId: input.cycleId,
        employeeId: input.employeeId,
        indicatorId: input.indicatorId,
        score: input.score,
        comment: input.comment,
        authorUserId: input.authorUserId,
      })
      .onConflictDoUpdate({
        target: [kpiManualRating.cycleId, kpiManualRating.indicatorId],
        set: {
          score: input.score,
          comment: input.comment,
          authorUserId: input.authorUserId,
          revision: sql`${kpiManualRating.revision} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },

  /**
   * Calcula S, F y el bono de un colaborador para el ciclo — bloquea si
   * falta alguna nota (§6, "Bloquear aprobación si hay una nota... sin
   * resolver"). Sobrescribe el `kpiResult`/`kpiPayout` previo del ciclo
   * (todavía no está aprobado, así que no hay snapshot que proteger).
   */
  async calculateForEmployee(tx: Db, organizationId: string, cycleId: string, employeeId: string) {
    const active = await kpiConfigService.getActivePlan(tx, employeeId);
    if (!active) throw new KpiPayoutError("El colaborador no tiene un plan de indicadores configurado");
    const config = await kpiConfigService.getActiveEmployeeConfig(tx, employeeId);
    if (!config) throw new KpiPayoutError("El colaborador no tiene sueldo/tasa configurados");

    const ratings = await this.listRatings(tx, employeeId, cycleId);
    const missing = ratings.filter((r) => !r.rating);
    if (missing.length > 0) {
      throw new KpiPayoutError(`Faltan notas: ${missing.map((m) => m.indicator.code).join(", ")}`);
    }

    const points: number[] = [];
    await tx.delete(kpiResult).where(and(eq(kpiResult.cycleId, cycleId), eq(kpiResult.employeeId, employeeId)));
    for (const { indicator, rating } of ratings) {
      const weight = Number(indicator.weight);
      const note = rating!.score;
      const weightedPoints = pointsForIndicator(weight, note);
      points.push(weightedPoints);
      await tx.insert(kpiResult).values({
        organizationId,
        cycleId,
        employeeId,
        indicatorId: indicator.id,
        rawNote: String(note),
        weight: String(weight),
        weightedPoints: String(weightedPoints),
        sourceSnapshot: {
          source: indicator.source,
          note:
            indicator.source === "MANUAL"
              ? "Nota directa de gerencia"
              : "Fase 1: digitado a mano por gerencia (automatización pendiente de Fase 2)",
          ratingId: rating!.id,
          ratingRevision: rating!.revision,
        },
      });
    }

    const sTotal = sumPoints(points);
    const fPercent = bonusFactorPercentForScore(sTotal);
    const salaryCents = config.fixedSalaryCents;
    const ratePercent = Number(config.bonusRatePercent);
    const maxCents = bonusMaxCents(salaryCents, ratePercent);
    const grossCents = bonusGrossCents(maxCents, fPercent);

    const [payout] = await tx
      .insert(kpiPayout)
      .values({
        organizationId,
        cycleId,
        employeeId,
        salarySnapshotCents: salaryCents,
        rateSnapshotPercent: String(ratePercent),
        sTotal: String(sTotal),
        fPercent: String(fPercent),
        bonusMaxCents: maxCents,
        bonusGrossCents: grossCents,
        status: "CALCULADO",
      })
      .onConflictDoUpdate({
        target: [kpiPayout.cycleId, kpiPayout.employeeId],
        set: {
          salarySnapshotCents: salaryCents,
          rateSnapshotPercent: String(ratePercent),
          sTotal: String(sTotal),
          fPercent: String(fPercent),
          bonusMaxCents: maxCents,
          bonusGrossCents: grossCents,
          status: "CALCULADO",
          approvedByUserId: null,
          approvedAt: null,
          updatedAt: new Date(),
        },
      })
      .returning();
    return payout;
  },

  async listPayouts(tx: Db, organizationId: string, cycleId: string) {
    return tx
      .select()
      .from(kpiPayout)
      .where(and(eq(kpiPayout.organizationId, organizationId), eq(kpiPayout.cycleId, cycleId)));
  },

  /** Marca aprobado un bono ya calculado (`status: "CALCULADO"`) — nunca uno que quedó "BORRADOR" sin recalcular. */
  async approve(tx: Db, organizationId: string, cycleId: string, employeeId: string, approvedByUserId: string) {
    const [row] = await tx
      .update(kpiPayout)
      .set({ status: "APROBADO", approvedByUserId, approvedAt: new Date() })
      .where(
        and(
          eq(kpiPayout.organizationId, organizationId),
          eq(kpiPayout.cycleId, cycleId),
          eq(kpiPayout.employeeId, employeeId),
          eq(kpiPayout.status, "CALCULADO"),
        ),
      )
      .returning();
    if (!row) throw new KpiPayoutError("El bono debe estar calculado antes de aprobarlo");
    return row;
  },

  /** Resultado aprobado de un colaborador en un ciclo — lo único que ve un `AGENTE` sobre sí mismo (`kpi:read_own`). */
  async getApprovedForEmployee(tx: Db, organizationId: string, employeeId: string, cycleId: string) {
    const [payout] = await tx
      .select()
      .from(kpiPayout)
      .where(
        and(
          eq(kpiPayout.organizationId, organizationId),
          eq(kpiPayout.cycleId, cycleId),
          eq(kpiPayout.employeeId, employeeId),
          eq(kpiPayout.status, "APROBADO"),
        ),
      );
    if (!payout) return null;
    const results = await tx
      .select({ result: kpiResult, indicator: kpiIndicator })
      .from(kpiResult)
      .innerJoin(kpiIndicator, eq(kpiIndicator.id, kpiResult.indicatorId))
      .where(and(eq(kpiResult.cycleId, cycleId), eq(kpiResult.employeeId, employeeId)));
    return { payout, results };
  },
};
