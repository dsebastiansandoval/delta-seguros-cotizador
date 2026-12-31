import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, withOrganization } from "@/db";
import { organizations, users } from "@/db/schema";
import { kpiCycleService } from "@/domains/kpi/services/kpi-cycle.service";
import { kpiSurveyService } from "@/domains/kpi/services/kpi-survey.service";
import { audit } from "@/domains/shared/audit";
import { requireCronSecret } from "@/lib/cron-auth";
import { sendKpiSurveyInvitationEmail } from "@/lib/email";
import { env } from "@/lib/env";

/** "YYYY-MM" del mes actual en America/Guayaquil — el período cuyo día 27 es el corte de este ciclo. */
function currentPeriodInGuayaquil(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guayaquil", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  return `${year}-${month}`;
}

/**
 * Vercel Cron, día 20 09:00 America/Guayaquil (`vercel.json`) — envía la
 * encuesta mensual de KPIs (Fase 2) a cada freelance con alguna asignación
 * activa, uno por organización. Reintentable: una invitación ya emitida
 * para el ciclo no se duplica ni reenvía (ver `issueInvitationsForCycle`).
 */
export async function POST(request: Request) {
  const unauthorized = requireCronSecret(request);
  if (unauthorized) return unauthorized;

  const period = currentPeriodInGuayaquil();
  const allOrgs = await db.select().from(organizations);
  let totalSent = 0;

  for (const org of allOrgs) {
    await withOrganization(org.id, async (tx) => {
      const cycle = await kpiCycleService.create(tx, org.id, period);
      const created = await kpiSurveyService.issueInvitationsForCycle(tx, org.id, cycle.id);

      for (const invite of created) {
        const [freelance] = await tx.select().from(users).where(eq(users.id, invite.freelanceId));
        if (!freelance) continue;
        await sendKpiSurveyInvitationEmail({
          to: freelance.email,
          fullName: freelance.fullName,
          link: `${env.APP_URL}/encuesta/${invite.rawToken}`,
        });
        totalSent++;
      }

      if (created.length > 0) {
        await audit(tx, {
          organizationId: org.id,
          userId: null,
          action: "kpi.survey_invitations_sent",
          entityType: "kpi_cycle",
          entityId: cycle.id,
          metadata: { period, count: created.length },
        });
      }
    });
  }

  return NextResponse.json({ ok: true, period, sent: totalSent });
}
