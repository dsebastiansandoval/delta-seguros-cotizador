"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withOrganization } from "@/db";
import { users } from "@/db/schema";
import { requirePermission } from "@/domains/identity/services/rbac.service";
import { KpiConfigError, kpiConfigService } from "@/domains/kpi/services/kpi-config.service";
import { KpiCycleError, kpiCycleService } from "@/domains/kpi/services/kpi-cycle.service";
import { KpiPayoutError, kpiPayoutService } from "@/domains/kpi/services/kpi-payout.service";
import { KpiSurveyError, kpiSurveyService } from "@/domains/kpi/services/kpi-survey.service";
import { audit } from "@/domains/shared/audit";
import { sendKpiResultEmail } from "@/lib/email";
import { dollarsToCents, formatUSD } from "@/domains/shared/money";
import type { ActionResult } from "./quote.actions";

const CONFIG_PATH = "/admin/kpi/configuracion";
const EVALUACION_PATH = "/admin/kpi/evaluacion";
const DASHBOARD_PATH = "/admin/kpi/dashboard";
const MIS_RESULTADOS_PATH = "/dashboard/kpi";

function errorResult(error: unknown): ActionResult {
  if (error instanceof KpiConfigError || error instanceof KpiCycleError || error instanceof KpiPayoutError || error instanceof KpiSurveyError) {
    return { ok: false, errors: { form: [error.message] } };
  }
  throw error;
}

export async function getKpiConfigOverview() {
  const session = await requirePermission("kpi:configure");
  return withOrganization(session.organizationId, async (tx) => {
    const employees = await kpiConfigService.listEmployees(tx, session.organizationId);
    const freelancers = await kpiConfigService.listFreelancers(tx, session.organizationId);
    const assignments = await kpiConfigService.listAssignments(tx, session.organizationId);
    const employeesWithConfig = await Promise.all(
      employees.map(async (employee) => ({
        employee,
        config: await kpiConfigService.getActiveEmployeeConfig(tx, employee.id),
        plan: await kpiConfigService.getActivePlan(tx, employee.id),
        surveyQuestions: await kpiSurveyService.listQuestions(tx, employee.id),
      })),
    );
    return { employeesWithConfig, freelancers, assignments };
  });
}

const surveyQuestionsSchema = z.object({
  employeeId: z.uuid(),
  questions: z.array(z.object({ code: z.string().min(1), label: z.string().min(1) })),
});

/** Preguntas del bloque de encuesta de un colaborador (§3-4, Fase 2) — Diego las carga/edita cuando confirme la redacción final. */
export async function saveSurveyQuestions(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:configure");
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("questions") ?? ""));
  } catch {
    return { ok: false, errors: { form: ["Datos inválidos"] } };
  }
  const parsed = surveyQuestionsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  await withOrganization(session.organizationId, async (tx) => {
    const rows = await kpiSurveyService.saveQuestions(tx, session.organizationId, parsed.data.employeeId, parsed.data.questions);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "kpi.survey_questions_saved",
      entityType: "kpi_survey_question",
      metadata: { employeeId: parsed.data.employeeId, count: rows.length },
    });
  });
  revalidatePath(CONFIG_PATH);
  return { ok: true, value: undefined };
}

const employeeConfigSchema = z.object({
  employeeId: z.uuid(),
  fixedSalaryDollars: z.coerce.number().positive(),
  bonusRatePercent: z.coerce.number().min(0).max(100),
});

export async function saveEmployeeConfig(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:configure");
  const parsed = employeeConfigSchema.safeParse({
    employeeId: formData.get("employeeId"),
    fixedSalaryDollars: formData.get("fixedSalaryDollars"),
    bonusRatePercent: formData.get("bonusRatePercent"),
  });
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  try {
    await withOrganization(session.organizationId, async (tx) => {
      const row = await kpiConfigService.setEmployeeConfig(tx, session.organizationId, parsed.data.employeeId, {
        fixedSalaryCents: dollarsToCents(parsed.data.fixedSalaryDollars),
        bonusRatePercent: parsed.data.bonusRatePercent,
        effectiveFrom: new Date().toISOString().slice(0, 10),
      });
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "kpi.employee_config_saved",
        entityType: "kpi_employee_config",
        entityId: row.id,
        metadata: { employeeId: parsed.data.employeeId },
      });
    });
  } catch (error) {
    return errorResult(error);
  }
  revalidatePath(CONFIG_PATH);
  return { ok: true, value: undefined };
}

const indicatorSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  weight: z.coerce.number().positive(),
  source: z.enum(["MANUAL", "SURVEY", "LEADS"]),
});

const planSchema = z.object({
  employeeId: z.uuid(),
  indicators: z.array(indicatorSchema).min(1),
});

export async function saveEmployeePlan(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:configure");
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("plan") ?? ""));
  } catch {
    return { ok: false, errors: { form: ["Datos inválidos"] } };
  }
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  try {
    await withOrganization(session.organizationId, async (tx) => {
      const plan = await kpiConfigService.savePlan(tx, session.organizationId, parsed.data.employeeId, parsed.data.indicators);
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "kpi.plan_saved",
        entityType: "kpi_plan",
        entityId: plan.id,
        metadata: { employeeId: parsed.data.employeeId, version: plan.version },
      });
    });
  } catch (error) {
    return errorResult(error);
  }
  revalidatePath(CONFIG_PATH);
  return { ok: true, value: undefined };
}

const assignmentSchema = z.object({ employeeId: z.uuid(), freelanceId: z.uuid() });

export async function addKpiAssignment(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:configure");
  const parsed = assignmentSchema.safeParse({
    employeeId: formData.get("employeeId"),
    freelanceId: formData.get("freelanceId"),
  });
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  await withOrganization(session.organizationId, async (tx) => {
    const row = await kpiConfigService.addAssignment(tx, session.organizationId, parsed.data.employeeId, parsed.data.freelanceId);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "kpi.assignment_added",
      entityType: "kpi_agent_assignment",
      entityId: row.id,
      metadata: parsed.data,
    });
  });
  revalidatePath(CONFIG_PATH);
  return { ok: true, value: undefined };
}

export async function removeKpiAssignment(formData: FormData): Promise<void> {
  const session = await requirePermission("kpi:configure");
  const id = z.uuid().parse(formData.get("id"));
  await withOrganization(session.organizationId, async (tx) => {
    await kpiConfigService.removeAssignment(tx, id);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "kpi.assignment_removed",
      entityType: "kpi_agent_assignment",
      entityId: id,
    });
  });
  revalidatePath(CONFIG_PATH);
}

const periodSchema = z.string().regex(/^\d{4}-\d{2}$/, "Período inválido");

export async function createKpiCycle(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:evaluate");
  const parsed = periodSchema.safeParse(formData.get("period"));
  if (!parsed.success) return { ok: false, errors: { form: [parsed.error.issues[0]?.message ?? "Período inválido"] } };

  try {
    await withOrganization(session.organizationId, async (tx) => {
      const cycle = await kpiCycleService.create(tx, session.organizationId, parsed.data);
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "kpi.cycle_created",
        entityType: "kpi_cycle",
        entityId: cycle.id,
        metadata: { period: parsed.data },
      });
    });
  } catch (error) {
    return errorResult(error);
  }
  revalidatePath(EVALUACION_PATH);
  return { ok: true, value: undefined };
}

export async function getKpiEvaluationOverview(cycleId: string) {
  const session = await requirePermission("kpi:evaluate");
  return withOrganization(session.organizationId, async (tx) => {
    const cycle = await kpiCycleService.get(tx, session.organizationId, cycleId);
    if (!cycle) return null;
    const employees = await kpiConfigService.listEmployees(tx, session.organizationId);
    const ratingsByEmployee = await Promise.all(
      employees.map(async (employee) => ({
        employee,
        ratings: await kpiPayoutService.listRatings(tx, session.organizationId, employee.id, cycleId),
      })),
    );
    return { cycle, ratingsByEmployee };
  });
}

const ratingSchema = z.object({
  cycleId: z.uuid(),
  employeeId: z.uuid(),
  indicatorId: z.uuid(),
  score: z.coerce.number().int().min(1).max(10),
  comment: z.string().optional(),
});

export async function saveKpiRating(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:evaluate");
  const parsed = ratingSchema.safeParse({
    cycleId: formData.get("cycleId"),
    employeeId: formData.get("employeeId"),
    indicatorId: formData.get("indicatorId"),
    score: formData.get("score"),
    comment: formData.get("comment") || undefined,
  });
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  try {
    await withOrganization(session.organizationId, async (tx) => {
      const row = await kpiPayoutService.saveRating(tx, session.organizationId, { ...parsed.data, authorUserId: session.userId });
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "kpi.rating_saved",
        entityType: "kpi_manual_rating",
        entityId: row.id,
        metadata: { score: parsed.data.score },
      });
    });
  } catch (error) {
    return errorResult(error);
  }
  revalidatePath(EVALUACION_PATH);
  return { ok: true, value: undefined };
}

/** Invitaciones de encuesta del ciclo (freelance, estado, respondió o no) — para la tabla de `/admin/kpi/evaluacion`. */
export async function getKpiSurveyInvitations(cycleId: string) {
  const session = await requirePermission("kpi:evaluate");
  return withOrganization(session.organizationId, (tx) => kpiSurveyService.listInvitationsForCycle(tx, session.organizationId, cycleId));
}

const substitutionSchema = z.object({
  cycleId: z.uuid(),
  employeeId: z.uuid(),
  freelanceId: z.uuid(),
  score: z.coerce.number().int().min(1).max(10),
  reason: z.string().optional(),
});

/** Nota sustitutiva de Diego cuando un freelance no respondió la encuesta — auditada, nunca se hace pasar por respuesta real (§3). */
export async function addKpiSubstitution(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:evaluate");
  const parsed = substitutionSchema.safeParse({
    cycleId: formData.get("cycleId"),
    employeeId: formData.get("employeeId"),
    freelanceId: formData.get("freelanceId"),
    score: formData.get("score"),
    reason: formData.get("reason") || undefined,
  });
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  await withOrganization(session.organizationId, async (tx) => {
    const row = await kpiSurveyService.addSubstitution(tx, session.organizationId, { ...parsed.data, authorUserId: session.userId });
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "kpi.survey_substitution_added",
      entityType: "kpi_survey_substitution",
      entityId: row.id,
      metadata: { freelanceId: parsed.data.freelanceId, employeeId: parsed.data.employeeId, score: parsed.data.score },
    });
  });
  revalidatePath(EVALUACION_PATH);
  return { ok: true, value: undefined };
}

export async function advanceKpiCycle(formData: FormData): Promise<void> {
  const session = await requirePermission("kpi:evaluate");
  const cycleId = z.uuid().parse(formData.get("cycleId"));
  await withOrganization(session.organizationId, async (tx) => {
    const cycle = await kpiCycleService.advance(tx, session.organizationId, cycleId);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "kpi.cycle_advanced",
      entityType: "kpi_cycle",
      entityId: cycleId,
      metadata: { status: cycle.status },
    });
  });
  revalidatePath(EVALUACION_PATH);
  revalidatePath(DASHBOARD_PATH);
}

export async function calculateKpiPayout(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:evaluate");
  const cycleId = z.uuid().parse(formData.get("cycleId"));
  const employeeId = z.uuid().parse(formData.get("employeeId"));
  try {
    await withOrganization(session.organizationId, async (tx) => {
      const payout = await kpiPayoutService.calculateForEmployee(tx, session.organizationId, cycleId, employeeId);
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "kpi.payout_calculated",
        entityType: "kpi_payout",
        entityId: payout.id,
        metadata: { sTotal: payout.sTotal, fPercent: payout.fPercent, bonusGrossCents: payout.bonusGrossCents },
      });
    });
  } catch (error) {
    return errorResult(error);
  }
  revalidatePath(EVALUACION_PATH);
  revalidatePath(DASHBOARD_PATH);
  return { ok: true, value: undefined };
}

export async function approveKpiPayout(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const session = await requirePermission("kpi:evaluate");
  const cycleId = z.uuid().parse(formData.get("cycleId"));
  const employeeId = z.uuid().parse(formData.get("employeeId"));
  let notify: { email: string; fullName: string; period: string; bonusGrossCents: number } | null = null;
  try {
    notify = await withOrganization(session.organizationId, async (tx) => {
      const payout = await kpiPayoutService.approve(tx, session.organizationId, cycleId, employeeId, session.userId);
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "kpi.payout_approved",
        entityType: "kpi_payout",
        entityId: payout.id,
        metadata: { bonusGrossCents: payout.bonusGrossCents },
      });
      const [employee] = await tx.select().from(users).where(eq(users.id, employeeId));
      const cycle = await kpiCycleService.get(tx, session.organizationId, cycleId);
      if (!employee || !cycle) return null;
      return { email: employee.email, fullName: employee.fullName, period: cycle.period, bonusGrossCents: payout.bonusGrossCents };
    });
  } catch (error) {
    return errorResult(error);
  }
  // No bloqueante: el bono ya quedó aprobado arriba, si el correo falla solo se loguea (sendKpiResultEmail).
  if (notify) {
    await sendKpiResultEmail({
      to: notify.email,
      fullName: notify.fullName,
      period: notify.period,
      bonusGrossFormatted: formatUSD(notify.bonusGrossCents),
    });
  }
  revalidatePath(DASHBOARD_PATH);
  revalidatePath(MIS_RESULTADOS_PATH);
  return { ok: true, value: undefined };
}

export async function getKpiDashboard() {
  const session = await requirePermission("kpi:evaluate");
  return withOrganization(session.organizationId, async (tx) => {
    const cycles = await kpiCycleService.list(tx, session.organizationId);
    const employees = await kpiConfigService.listEmployees(tx, session.organizationId);
    return { cycles, employees };
  });
}

export async function getKpiDashboardForCycle(cycleId: string) {
  const session = await requirePermission("kpi:evaluate");
  return withOrganization(session.organizationId, async (tx) => {
    const payouts = await kpiPayoutService.listPayouts(tx, session.organizationId, cycleId);
    const employees = await kpiConfigService.listEmployees(tx, session.organizationId);
    return { payouts, employees };
  });
}

/** "Mis resultados" — un `AGENTE` solo ve su propio bono aprobado de un ciclo (`kpi:read_own`). */
export async function getMyKpiResult(cycleId: string) {
  const session = await requirePermission("kpi:read_own");
  return withOrganization(session.organizationId, (tx) =>
    kpiPayoutService.getApprovedForEmployee(tx, session.organizationId, session.userId, cycleId),
  );
}

export async function listMyKpiCycles() {
  const session = await requirePermission("kpi:read_own");
  return withOrganization(session.organizationId, (tx) => kpiCycleService.list(tx, session.organizationId));
}
