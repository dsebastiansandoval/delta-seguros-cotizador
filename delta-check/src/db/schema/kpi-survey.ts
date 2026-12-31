import { boolean, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, organizationId, timestamps } from "./_helpers";
import { kpiSurveyInvitationStatusEnum } from "./enums";
import { kpiCycle } from "./kpi";
import { users } from "./identity";

/**
 * Encuesta mensual a freelance (Fase 2) — ver KPIS-REMUNERACION-VARIABLE.md
 * §3-4 y ARCHITECTURE.md (grep "Fase 2"). `kpiSurveyInvitation`/
 * `kpiSurveyResponse` viven **sin política RLS**, igual que `users` — el
 * freelance no tiene sesión ni organización conocida de antemano, así que
 * el hash del token es el único límite de seguridad (mismo patrón que
 * `users.passwordResetTokenHash`, ver `src/lib/token.ts`).
 */

/** 🏢 Preguntas del bloque de un colaborador — Diego las carga/edita cuando confirme la redacción final. */
export const kpiSurveyQuestion = pgTable("kpi_survey_question", {
  id: id(),
  organizationId: organizationId(),
  employeeId: uuid("employee_id")
    .notNull()
    .references(() => users.id),
  code: text("code").notNull(),
  label: text("label").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  ...timestamps,
});

/** Sin RLS — una invitación por (ciclo, freelance), identificada por el hash de su token, no por sesión/organización. */
export const kpiSurveyInvitation = pgTable(
  "kpi_survey_invitation",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => kpiCycle.id),
    freelanceId: uuid("freelance_id")
      .notNull()
      .references(() => users.id),
    tokenHash: text("token_hash").notNull(),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    status: kpiSurveyInvitationStatusEnum("status").notNull().default("PENDIENTE"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("kpi_survey_invitation_cycle_freelance_idx").on(t.cycleId, t.freelanceId),
    uniqueIndex("kpi_survey_invitation_token_hash_idx").on(t.tokenHash),
  ],
);

/** Sin RLS — vive detrás del mismo token que su invitación. `noApplicable: true` = "No aplica" explícito, distinto de nunca haber respondido esa pregunta (sin fila). */
export const kpiSurveyResponse = pgTable(
  "kpi_survey_response",
  {
    id: id(),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => kpiSurveyInvitation.id),
    questionId: uuid("question_id")
      .notNull()
      .references(() => kpiSurveyQuestion.id),
    score: integer("score"),
    noApplicable: boolean("no_applicable").notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_survey_response_invitation_question_idx").on(t.invitationId, t.questionId)],
);

/** 🏢 Nota sustitutiva de Diego cuando un freelance no responde — auditada, nunca se hace pasar por una respuesta real (§3 del documento). */
export const kpiSurveySubstitution = pgTable(
  "kpi_survey_substitution",
  {
    id: id(),
    organizationId: organizationId(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => kpiCycle.id),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => users.id),
    freelanceId: uuid("freelance_id")
      .notNull()
      .references(() => users.id),
    score: integer("score").notNull(),
    reason: text("reason"),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [uniqueIndex("kpi_survey_substitution_cycle_freelance_employee_idx").on(t.cycleId, t.freelanceId, t.employeeId)],
);
