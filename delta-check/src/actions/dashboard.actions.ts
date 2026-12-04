"use server";

import { withOrganization } from "@/db";
import { requirePermission } from "@/domains/identity/services/rbac.service";
import { dashboardService } from "@/domains/dashboard/services/dashboard.service";
import { parseDashboardRange } from "@/domains/dashboard/services/date-range";

type RangeParams = { desde?: string; hasta?: string; todo?: string };

/**
 * Vista agregada del tenant, solo de los ramos del usuario — gate por
 * quote:read_all, mismo nivel que ver comisiones de todos los agentes.
 * `params` es el filtro de fecha global del dashboard (date-range.ts).
 */
export async function getDashboardSummary(params: RangeParams = {}) {
  const session = await requirePermission("quote:read_all");
  const branches = [...session.branches];
  if (!branches.length) return null;
  const range = parseDashboardRange(params);
  return withOrganization(session.organizationId, (tx) =>
    dashboardService.getSummary(tx, session.organizationId, branches, range),
  );
}

/** Reporte por ejecutivo — mismo permiso que el resto del dashboard (ve a todos los agentes), solo sus ramos. */
export async function getAgentReport(params: RangeParams & { ramo?: string }) {
  const session = await requirePermission("quote:read_all");
  const range = parseDashboardRange(params);
  const branch: "AUTOS" | "SALUD" | undefined =
    (params.ramo === "AUTOS" || params.ramo === "SALUD") && session.branches.has(params.ramo) ? params.ramo : undefined;
  const report = await withOrganization(session.organizationId, (tx) =>
    dashboardService.getAgentReport(tx, session.organizationId, { range, branch, branches: [...session.branches] }),
  );
  return { range, branch, ...report };
}
