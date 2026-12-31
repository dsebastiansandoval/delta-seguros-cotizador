import { NextResponse } from "next/server";
import { db, withOrganization } from "@/db";
import { organizations } from "@/db/schema";
import { kpiCycleService } from "@/domains/kpi/services/kpi-cycle.service";
import { audit } from "@/domains/shared/audit";
import { requireCronSecret } from "@/lib/cron-auth";

/**
 * Vercel Cron, día 27 23:59:59 America/Guayaquil (`vercel.json`) — congela
 * el corte (`ABIERTO` → `CORTE_CONGELADO`) de cualquier ciclo cuyo
 * `cutoffAt` ya pasó, uno por organización. Automatiza el mismo botón
 * "Cerrar corte" que ya existe en `/admin/kpi/evaluacion` — si el cron
 * falla, Diego puede seguir usando el botón a mano.
 */
export async function POST(request: Request) {
  const unauthorized = requireCronSecret(request);
  if (unauthorized) return unauthorized;

  const allOrgs = await db.select().from(organizations);
  const now = new Date();
  let advanced = 0;

  for (const org of allOrgs) {
    await withOrganization(org.id, async (tx) => {
      const cycles = await kpiCycleService.list(tx, org.id);
      for (const cycle of cycles) {
        if (cycle.status !== "ABIERTO" || cycle.cutoffAt > now) continue;
        await kpiCycleService.advance(tx, org.id, cycle.id);
        await audit(tx, {
          organizationId: org.id,
          userId: null,
          action: "kpi.cycle_cutoff_auto",
          entityType: "kpi_cycle",
          entityId: cycle.id,
        });
        advanced++;
      }
    });
  }

  return NextResponse.json({ ok: true, advanced });
}
