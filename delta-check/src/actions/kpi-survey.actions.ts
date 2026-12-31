"use server";

import { z } from "zod";
import { db, withOrganization } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { kpiSurveyService } from "@/domains/kpi/services/kpi-survey.service";
import { audit } from "@/domains/shared/audit";
import { rateLimit } from "@/lib/rate-limit";
import type { ActionResult } from "./quote.actions";

/**
 * Encuesta pública de KPIs (`/encuesta/[token]`, Fase 2) — sin sesión, el
 * freelance nunca tiene cuenta en el sistema. Mismo criterio que
 * `password.actions.ts`: usa `db` directo para la lectura por token
 * (`kpiSurveyInvitation` no tiene RLS, ver migración `rls/0028_kpi_survey.sql`),
 * y `withOrganization` solo para la escritura, una vez que ya se conoce
 * la organización de la invitación encontrada.
 */
export async function getSurveyFormData(rawToken: string) {
  await rateLimit(`kpi-survey-view:${rawToken}`, { limit: 20, window: "1 m" });
  const invitation = await kpiSurveyService.findInvitationByToken(db, rawToken);
  if (!invitation) return null;

  const [freelance] = await db.select().from(users).where(eq(users.id, invitation.freelanceId));
  if (!freelance) return null;

  const blocks = await withOrganization(invitation.organizationId, (tx) =>
    kpiSurveyService.blocksForFreelance(tx, invitation.organizationId, invitation.freelanceId),
  );
  return { freelanceName: freelance.fullName, alreadyResponded: invitation.respondedAt != null, blocks };
}

const answerSchema = z.object({
  questionId: z.uuid(),
  score: z.coerce.number().int().min(1).max(10).optional(),
  noApplicable: z.coerce.boolean().default(false),
});

const submitSchema = z.object({
  token: z.string().min(1),
  answers: z.array(answerSchema).min(1),
});

export async function submitKpiSurveyResponses(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const rawToken = String(formData.get("token") ?? "");
  await rateLimit(`kpi-survey-submit:${rawToken}`, { limit: 10, window: "1 m" });

  let rawAnswers: unknown;
  try {
    rawAnswers = JSON.parse(String(formData.get("answers") ?? ""));
  } catch {
    return { ok: false, errors: { form: ["Datos inválidos"] } };
  }
  const parsed = submitSchema.safeParse({ token: rawToken, answers: rawAnswers });
  if (!parsed.success) return { ok: false, errors: { form: ["Datos inválidos"] } };

  const invitation = await kpiSurveyService.findInvitationByToken(db, parsed.data.token);
  if (!invitation) {
    return { ok: false, errors: { form: ["Ese link venció o ya se usó — pedí uno nuevo a info@deltaseguros.com.ec"] } };
  }

  await withOrganization(invitation.organizationId, async (tx) => {
    await kpiSurveyService.submitResponses(
      tx,
      invitation.id,
      parsed.data.answers.map((a) => ({ questionId: a.questionId, score: a.noApplicable ? null : (a.score ?? null), noApplicable: a.noApplicable })),
    );
    await audit(tx, {
      organizationId: invitation.organizationId,
      userId: null,
      action: "kpi.survey_responded",
      entityType: "kpi_survey_invitation",
      entityId: invitation.id,
    });
  });

  return { ok: true, value: undefined };
}
