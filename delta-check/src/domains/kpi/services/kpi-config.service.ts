import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { kpiAgentAssignment, kpiEmployeeConfig, kpiIndicator, kpiPlan, roles, userRoles, users } from "@/db/schema";

export class KpiConfigError extends Error {}

type IndicatorInput = { code: string; label: string; weight: number; source: "MANUAL" | "SURVEY" | "LEADS" };

/**
 * Configuración de colaboradores (Fase 1) — ver KPIS-REMUNERACION-VARIABLE.md.
 * "Colaborador" = usuario con rol `AGENTE`; "freelance" = usuario con rol `FREELANCE`.
 */
export const kpiConfigService = {
  /** Usuarios `AGENTE` de la organización — los posibles "colaboradores" a configurar. */
  async listEmployees(tx: Db, organizationId: string) {
    return tx
      .select({ id: users.id, email: users.email, fullName: users.fullName })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(and(eq(users.organizationId, organizationId), eq(roles.code, "AGENTE")))
      .orderBy(asc(users.fullName));
  },

  /** Usuarios `FREELANCE` de la organización — posibles asignados a un colaborador. */
  async listFreelancers(tx: Db, organizationId: string) {
    return tx
      .select({ id: users.id, email: users.email, fullName: users.fullName })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(and(eq(users.organizationId, organizationId), eq(roles.code, "FREELANCE")))
      .orderBy(asc(users.fullName));
  },

  /** Config vigente (sueldo fijo + tasa de bono) de un colaborador — la fila con `effectiveTo` nulo. */
  async getActiveEmployeeConfig(tx: Db, employeeId: string) {
    const [row] = await tx
      .select()
      .from(kpiEmployeeConfig)
      .where(and(eq(kpiEmployeeConfig.employeeId, employeeId), isNull(kpiEmployeeConfig.effectiveTo)))
      .orderBy(desc(kpiEmployeeConfig.effectiveFrom))
      .limit(1);
    return row ?? null;
  },

  /**
   * Cierra la config vigente (si hay) y abre una nueva — nunca se edita una
   * fila vieja, histórico por rango de fechas (§ "Esquema" del plan).
   */
  async setEmployeeConfig(
    tx: Db,
    organizationId: string,
    employeeId: string,
    input: { fixedSalaryCents: number; bonusRatePercent: number; effectiveFrom: string },
  ) {
    const current = await this.getActiveEmployeeConfig(tx, employeeId);
    if (current) {
      await tx
        .update(kpiEmployeeConfig)
        .set({ effectiveTo: input.effectiveFrom, active: false })
        .where(eq(kpiEmployeeConfig.id, current.id));
    }
    const [row] = await tx
      .insert(kpiEmployeeConfig)
      .values({
        organizationId,
        employeeId,
        effectiveFrom: input.effectiveFrom,
        fixedSalaryCents: input.fixedSalaryCents,
        bonusRatePercent: String(input.bonusRatePercent),
      })
      .returning();
    return row;
  },

  /** Plan vigente de un colaborador con sus indicadores activos. */
  async getActivePlan(tx: Db, employeeId: string) {
    const [plan] = await tx
      .select()
      .from(kpiPlan)
      .where(and(eq(kpiPlan.employeeId, employeeId), eq(kpiPlan.active, true)))
      .orderBy(desc(kpiPlan.version))
      .limit(1);
    if (!plan) return null;
    const indicators = await tx
      .select()
      .from(kpiIndicator)
      .where(and(eq(kpiIndicator.planId, plan.id), eq(kpiIndicator.active, true)))
      .orderBy(asc(kpiIndicator.code));
    return { plan, indicators };
  },

  /**
   * Reemplaza el plan vigente de un colaborador por una nueva versión — los
   * pesos activos deben sumar 100 (§5). Nunca se editan los indicadores de
   * un plan viejo (quedan como snapshot de ciclos ya calculados contra él).
   */
  async savePlan(tx: Db, organizationId: string, employeeId: string, indicators: IndicatorInput[]) {
    const totalWeight = indicators.reduce((sum, i) => sum + i.weight, 0);
    if (Math.abs(totalWeight - 100) > 0.01) {
      throw new KpiConfigError(`Los pesos deben sumar 100 (suman ${totalWeight})`);
    }
    const current = await this.getActivePlan(tx, employeeId);
    const nextVersion = (current?.plan.version ?? 0) + 1;
    if (current) {
      await tx
        .update(kpiPlan)
        .set({ active: false, effectiveTo: new Date().toISOString().slice(0, 10) })
        .where(eq(kpiPlan.id, current.plan.id));
    }
    const [plan] = await tx
      .insert(kpiPlan)
      .values({
        organizationId,
        employeeId,
        version: nextVersion,
        effectiveFrom: new Date().toISOString().slice(0, 10),
      })
      .returning();
    await tx.insert(kpiIndicator).values(
      indicators.map((i) => ({
        organizationId,
        planId: plan.id,
        code: i.code,
        label: i.label,
        weight: String(i.weight),
        source: i.source,
      })),
    );
    return plan;
  },

  /** Asignaciones vigentes (muchos a muchos) de freelance por colaborador. */
  async listAssignments(tx: Db, organizationId: string) {
    return tx
      .select({
        id: kpiAgentAssignment.id,
        employeeId: kpiAgentAssignment.employeeId,
        freelanceId: kpiAgentAssignment.freelanceId,
      })
      .from(kpiAgentAssignment)
      .where(and(eq(kpiAgentAssignment.organizationId, organizationId), eq(kpiAgentAssignment.active, true)));
  },

  async addAssignment(tx: Db, organizationId: string, employeeId: string, freelanceId: string) {
    const [row] = await tx
      .insert(kpiAgentAssignment)
      .values({
        organizationId,
        employeeId,
        freelanceId,
        effectiveFrom: new Date().toISOString().slice(0, 10),
      })
      .onConflictDoUpdate({
        target: [kpiAgentAssignment.employeeId, kpiAgentAssignment.freelanceId],
        set: { active: true, effectiveTo: null },
      })
      .returning();
    return row;
  },

  async removeAssignment(tx: Db, assignmentId: string) {
    await tx
      .update(kpiAgentAssignment)
      .set({ active: false, effectiveTo: new Date().toISOString().slice(0, 10) })
      .where(eq(kpiAgentAssignment.id, assignmentId));
  },
};
