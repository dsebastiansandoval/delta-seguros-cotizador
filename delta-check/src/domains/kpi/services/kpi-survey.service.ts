import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { kpiAgentAssignment, kpiSurveyInvitation, kpiSurveyQuestion, kpiSurveyResponse, kpiSurveySubstitution, users } from "@/db/schema";
import { generateToken, hashToken } from "@/lib/token";
import { averageScores, consolidateSurveyNote } from "./kpi-calculation.service";

export class KpiSurveyError extends Error {}

const TOKEN_TTL_MS = 10 * 24 * 60 * 60 * 1000; // 10 días — alcanza del envío (día 20) al corte (día 27) con margen

/**
 * Encuesta mensual a freelance (Fase 2) — ver KPIS-REMUNERACION-VARIABLE.md
 * §3-4. `kpiSurveyInvitation`/`kpiSurveyResponse` no llevan RLS (ver
 * migración `rls/0028_kpi_survey.sql`): las funciones que las tocan antes
 * de conocer la organización (`findInvitationByToken`) reciben `db` plano,
 * nunca una `tx` de `withOrganization`.
 */
export const kpiSurveyService = {
  async listQuestions(tx: Db, employeeId: string) {
    return tx
      .select()
      .from(kpiSurveyQuestion)
      .where(and(eq(kpiSurveyQuestion.employeeId, employeeId), eq(kpiSurveyQuestion.active, true)))
      .orderBy(asc(kpiSurveyQuestion.sortOrder));
  },

  async saveQuestions(tx: Db, organizationId: string, employeeId: string, questions: { code: string; label: string }[]) {
    await tx.update(kpiSurveyQuestion).set({ active: false }).where(eq(kpiSurveyQuestion.employeeId, employeeId));
    if (questions.length === 0) return [];
    return tx
      .insert(kpiSurveyQuestion)
      .values(questions.map((q, i) => ({ organizationId, employeeId, code: q.code, label: q.label, sortOrder: i })))
      .returning();
  },

  /** Crea (si no existe) una invitación por freelance asignado a algún colaborador, para el ciclo dado. Devuelve solo las recién creadas, con su token crudo (para el correo). */
  async issueInvitationsForCycle(tx: Db, organizationId: string, cycleId: string) {
    const assignments = await tx
      .selectDistinct({ freelanceId: kpiAgentAssignment.freelanceId })
      .from(kpiAgentAssignment)
      .where(and(eq(kpiAgentAssignment.organizationId, organizationId), eq(kpiAgentAssignment.active, true)));

    const created: { invitationId: string; freelanceId: string; rawToken: string }[] = [];
    for (const { freelanceId } of assignments) {
      const [existing] = await tx
        .select({ id: kpiSurveyInvitation.id })
        .from(kpiSurveyInvitation)
        .where(and(eq(kpiSurveyInvitation.cycleId, cycleId), eq(kpiSurveyInvitation.freelanceId, freelanceId)));
      if (existing) continue;

      const rawToken = generateToken();
      const [invitation] = await tx
        .insert(kpiSurveyInvitation)
        .values({
          organizationId,
          cycleId,
          freelanceId,
          tokenHash: hashToken(rawToken),
          tokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS),
          sentAt: new Date(),
          status: "ENVIADA",
        })
        .returning();
      created.push({ invitationId: invitation.id, freelanceId, rawToken });
    }
    return created;
  },

  async listInvitationsForCycle(tx: Db, organizationId: string, cycleId: string) {
    const invitations = await tx
      .select({ invitation: kpiSurveyInvitation, freelance: { id: users.id, fullName: users.fullName, email: users.email } })
      .from(kpiSurveyInvitation)
      .innerJoin(users, eq(users.id, kpiSurveyInvitation.freelanceId))
      .where(and(eq(kpiSurveyInvitation.organizationId, organizationId), eq(kpiSurveyInvitation.cycleId, cycleId)));
    return invitations;
  },

  /** Busca la invitación vigente por el token del link — sin organización conocida de antemano, `tx` debe ser `db` plano. */
  async findInvitationByToken(tx: Db, rawToken: string) {
    const [invitation] = await tx
      .select()
      .from(kpiSurveyInvitation)
      .where(eq(kpiSurveyInvitation.tokenHash, hashToken(rawToken)))
      .limit(1);
    if (!invitation || invitation.tokenExpiresAt < new Date()) return null;
    return invitation;
  },

  /** Colaboradores asignados a un freelance (para armar los bloques del formulario) con sus preguntas activas. */
  async blocksForFreelance(tx: Db, organizationId: string, freelanceId: string) {
    const assignments = await tx
      .select({ employeeId: kpiAgentAssignment.employeeId, employeeName: users.fullName })
      .from(kpiAgentAssignment)
      .innerJoin(users, eq(users.id, kpiAgentAssignment.employeeId))
      .where(and(eq(kpiAgentAssignment.organizationId, organizationId), eq(kpiAgentAssignment.freelanceId, freelanceId), eq(kpiAgentAssignment.active, true)));

    return Promise.all(
      assignments.map(async (a) => ({
        employeeId: a.employeeId,
        employeeName: a.employeeName,
        questions: await this.listQuestions(tx, a.employeeId),
      })),
    );
  },

  /** Guarda las respuestas del formulario y marca la invitación respondida — se llama dentro de `withOrganization(invitation.organizationId, ...)`. */
  async submitResponses(tx: Db, invitationId: string, answers: { questionId: string; score: number | null; noApplicable: boolean }[]) {
    if (answers.length === 0) throw new KpiSurveyError("No hay respuestas para guardar");
    await tx.delete(kpiSurveyResponse).where(eq(kpiSurveyResponse.invitationId, invitationId));
    await tx.insert(kpiSurveyResponse).values(
      answers.map((a) => ({ invitationId, questionId: a.questionId, score: a.noApplicable ? null : a.score, noApplicable: a.noApplicable })),
    );
    await tx
      .update(kpiSurveyInvitation)
      .set({ respondedAt: new Date(), status: "RESPONDIDA" })
      .where(eq(kpiSurveyInvitation.id, invitationId));
  },

  async addSubstitution(
    tx: Db,
    organizationId: string,
    input: { cycleId: string; employeeId: string; freelanceId: string; score: number; reason?: string; authorUserId: string },
  ) {
    const [row] = await tx
      .insert(kpiSurveySubstitution)
      .values({ organizationId, ...input })
      .onConflictDoUpdate({
        target: [kpiSurveySubstitution.cycleId, kpiSurveySubstitution.freelanceId, kpiSurveySubstitution.employeeId],
        set: { score: input.score, reason: input.reason, authorUserId: input.authorUserId, updatedAt: new Date() },
      })
      .returning();
    await tx
      .update(kpiSurveyInvitation)
      .set({ status: "SUSTITUIDA" })
      .where(and(eq(kpiSurveyInvitation.cycleId, input.cycleId), eq(kpiSurveyInvitation.freelanceId, input.freelanceId), isNull(kpiSurveyInvitation.respondedAt)));
    return row;
  },

  /**
   * Nota consolidada del único indicador SURVEY de un colaborador en un
   * ciclo (§3): promedio de cada freelance que respondió (excluyendo "No
   * aplica") o su sustitución, luego promedio de esos promedios. `null`
   * si nadie tiene nota numérica — el indicador queda pendiente, igual
   * que una nota manual faltante.
   */
  async resolveSurveyNote(tx: Db, organizationId: string, cycleId: string, employeeId: string): Promise<number | null> {
    const assignedFreelanceIds = (
      await tx
        .select({ freelanceId: kpiAgentAssignment.freelanceId })
        .from(kpiAgentAssignment)
        .where(and(eq(kpiAgentAssignment.organizationId, organizationId), eq(kpiAgentAssignment.employeeId, employeeId), eq(kpiAgentAssignment.active, true)))
    ).map((r) => r.freelanceId);
    if (assignedFreelanceIds.length === 0) return null;

    const questionIds = (await this.listQuestions(tx, employeeId)).map((q) => q.id);
    const substitutions = await tx
      .select()
      .from(kpiSurveySubstitution)
      .where(and(eq(kpiSurveySubstitution.cycleId, cycleId), eq(kpiSurveySubstitution.employeeId, employeeId)));
    const substitutionByFreelance = new Map(substitutions.map((s) => [s.freelanceId, s.score]));

    const invitations =
      questionIds.length === 0
        ? []
        : await tx
            .select()
            .from(kpiSurveyInvitation)
            .where(and(eq(kpiSurveyInvitation.cycleId, cycleId), inArray(kpiSurveyInvitation.freelanceId, assignedFreelanceIds)));

    const freelanceAverages: (number | null)[] = [];
    for (const freelanceId of assignedFreelanceIds) {
      const substituted = substitutionByFreelance.get(freelanceId);
      if (substituted != null) {
        freelanceAverages.push(substituted);
        continue;
      }
      const invitation = invitations.find((i) => i.freelanceId === freelanceId);
      if (!invitation) {
        freelanceAverages.push(null);
        continue;
      }
      const responses = await tx
        .select()
        .from(kpiSurveyResponse)
        .where(and(eq(kpiSurveyResponse.invitationId, invitation.id), inArray(kpiSurveyResponse.questionId, questionIds)));
      const numeric = responses.filter((r) => !r.noApplicable && r.score != null).map((r) => r.score as number);
      freelanceAverages.push(averageScores(numeric));
    }

    return consolidateSurveyNote(freelanceAverages);
  },
};
