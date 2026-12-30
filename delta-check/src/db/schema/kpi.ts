import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, organizationId, timestamps } from "./_helpers";
import { kpiCycleStatusEnum, kpiIndicatorSourceEnum } from "./enums";
import { users } from "./identity";

/**
 * KPIs y remuneración variable (Fase 1) — ver KPIS-REMUNERACION-VARIABLE.md
 * en la raíz del repo por la especificación completa (Diego Viera, Beta
 * 1.0, dic-2026). "Colaborador" del documento = usuario `AGENTE`;
 * "freelance" = usuario `FREELANCE`.
 */

/** 🏢 Sueldo fijo y tasa máxima de bono de un colaborador (`AGENTE`), por rango de vigencia — nunca se borra una fila vieja, se cierra `effectiveTo` y se abre una nueva. */
export const kpiEmployeeConfig = pgTable("kpi_employee_config", {
  id: id(),
  organizationId: organizationId(),
  employeeId: uuid("employee_id")
    .notNull()
    .references(() => users.id),
  effectiveFrom: date("effective_from").notNull(),
  effectiveTo: date("effective_to"),
  fixedSalaryCents: bigint("fixed_salary_cents", { mode: "number" }).notNull(),
  bonusRatePercent: numeric("bonus_rate_percent", { precision: 5, scale: 2 }).notNull(),
  active: boolean("active").notNull().default(true),
  ...timestamps,
});

/** 🏢 Asignación muchos-a-muchos: un freelance puede atender a varios colaboradores a la vez (y viceversa). */
export const kpiAgentAssignment = pgTable(
  "kpi_agent_assignment",
  {
    id: id(),
    organizationId: organizationId(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => users.id),
    freelanceId: uuid("freelance_id")
      .notNull()
      .references(() => users.id),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    active: boolean("active").notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_agent_assignment_employee_freelance_idx").on(t.employeeId, t.freelanceId)],
);

/** 🏢 Versión del set de indicadores de un colaborador — nuevo `version` cuando cambian pesos, nunca se edita uno aprobado retroactivamente. */
export const kpiPlan = pgTable("kpi_plan", {
  id: id(),
  organizationId: organizationId(),
  employeeId: uuid("employee_id")
    .notNull()
    .references(() => users.id),
  version: integer("version").notNull().default(1),
  effectiveFrom: date("effective_from").notNull(),
  effectiveTo: date("effective_to"),
  active: boolean("active").notNull().default(true),
  ...timestamps,
});

/** 🏢 Un indicador del plan (ej. "R-01"). La suma de los `weight` activos de un plan debe dar 100 — validado en el servicio, no en la base. */
export const kpiIndicator = pgTable("kpi_indicator", {
  id: id(),
  organizationId: organizationId(),
  planId: uuid("plan_id")
    .notNull()
    .references(() => kpiPlan.id),
  code: text("code").notNull(),
  label: text("label").notNull(),
  weight: numeric("weight", { precision: 5, scale: 2 }).notNull(),
  source: kpiIndicatorSourceEnum("source").notNull(),
  active: boolean("active").notNull().default(true),
  ...timestamps,
});

/** 🏢 Ciclo mensual (día 28 del mes anterior a día 27 del actual, America/Guayaquil). Corte único, sin corte adicional de ventas. */
export const kpiCycle = pgTable(
  "kpi_cycle",
  {
    id: id(),
    organizationId: organizationId(),
    period: text("period").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(),
    surveySendAt: timestamp("survey_send_at", { withTimezone: true }),
    payrollMonth: text("payroll_month").notNull(),
    status: kpiCycleStatusEnum("status").notNull().default("ABIERTO"),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_cycle_org_period_idx").on(t.organizationId, t.period)],
);

/**
 * 🏢 Nota manual de Diego para un indicador de un ciclo — "última versión
 * gana": único por (cycleId, indicatorId), `revision` se incrementa en el
 * servicio en cada guardado en vez de insertar una fila nueva. Nota
 * faltante = pendiente, nunca 0 (ver `kpiResult`, que es lo que sí queda
 * fijo tras aprobar).
 */
export const kpiManualRating = pgTable(
  "kpi_manual_rating",
  {
    id: id(),
    organizationId: organizationId(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => kpiCycle.id),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => users.id),
    indicatorId: uuid("indicator_id")
      .notNull()
      .references(() => kpiIndicator.id),
    score: integer("score").notNull(),
    comment: text("comment"),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id),
    revision: integer("revision").notNull().default(1),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_manual_rating_cycle_indicator_idx").on(t.cycleId, t.indicatorId)],
);

/** 🏢 Resultado calculado por indicador — snapshot inmutable (nunca editado a mano), para que un cambio de config posterior no altere un ciclo ya aprobado. */
export const kpiResult = pgTable(
  "kpi_result",
  {
    id: id(),
    organizationId: organizationId(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => kpiCycle.id),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => users.id),
    indicatorId: uuid("indicator_id")
      .notNull()
      .references(() => kpiIndicator.id),
    rawNote: numeric("raw_note", { precision: 4, scale: 2 }).notNull(),
    weight: numeric("weight", { precision: 5, scale: 2 }).notNull(),
    weightedPoints: numeric("weighted_points", { precision: 6, scale: 2 }).notNull(),
    sourceSnapshot: jsonb("source_snapshot").notNull(),
    version: integer("version").notNull().default(1),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_result_cycle_indicator_idx").on(t.cycleId, t.indicatorId)],
);

/** 🏢 Bono del ciclo por colaborador — snapshots de sueldo/tasa al momento del cálculo, nunca el valor "actual" de `kpiEmployeeConfig` si el ciclo ya está aprobado. */
export const kpiPayout = pgTable(
  "kpi_payout",
  {
    id: id(),
    organizationId: organizationId(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => kpiCycle.id),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => users.id),
    salarySnapshotCents: bigint("salary_snapshot_cents", { mode: "number" }).notNull(),
    rateSnapshotPercent: numeric("rate_snapshot_percent", { precision: 5, scale: 2 }).notNull(),
    sTotal: numeric("s_total", { precision: 6, scale: 2 }).notNull(),
    fPercent: numeric("f_percent", { precision: 5, scale: 2 }).notNull(),
    bonusMaxCents: bigint("bonus_max_cents", { mode: "number" }).notNull(),
    bonusGrossCents: bigint("bonus_gross_cents", { mode: "number" }).notNull(),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    status: text("status").notNull().default("BORRADOR"),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_payout_cycle_employee_idx").on(t.cycleId, t.employeeId)],
);
