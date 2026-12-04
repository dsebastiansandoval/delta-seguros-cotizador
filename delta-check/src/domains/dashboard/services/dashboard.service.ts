import { and, count, countDistinct, eq, gte, inArray, lt, lte, ne, sum } from "drizzle-orm";
import type { Db } from "@/db";
import { quoteOptions, quoteRisks, quotes } from "@/db/schema/quoting";
import { policies, commissions, claims } from "@/db/schema/policies";
import { users } from "@/db/schema/identity";
import { buildAgentReport } from "./agent-report";
import { previousEquivalentRange, type DashboardRange } from "./date-range";

const toDateStr = (d: Date) => d.toISOString().slice(0, 10);

/**
 * % de cambio vs. el mes anterior — `null` (no un 0% fabricado) cuando no
 * hay línea base (mes anterior en 0), mismo criterio que "nunca fabricar un
 * dato que no tenemos" del resto del proyecto.
 */
function monthOverMonth(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/**
 * KPIs — sin equivalente real en el Excel (`DASHBOARD`/`BASE DASHBOARD`
 * están completamente vacías, sin una sola fórmula COUNTIF/SUMIF que
 * defina qué métrica mostrar — confirmado al auditar Fase 3, EXCEL-AUDIT.md
 * §4). Estas métricas son diseño de Cotizador Delta Seguros sobre los datos que el
 * propio dominio ya genera, no algo extraído del archivo original.
 */
export const dashboardService = {
  /**
   * Solo los ramos del usuario (users.branches), mismo criterio que Cartera
   * y Back-office. `range` es el filtro de fecha global del dashboard
   * (pedido de Diego, dic-2026: poder filtrar/manipular todos los KPIs, no
   * solo "Producción por ejecutivo") — ver date-range.ts. La única
   * excepción es "renovaciones próximas", que es una alerta operativa hacia
   * adelante ("qué vence en los próximos 30 días desde hoy") y no se mueve
   * con `range`.
   */
  async getSummary(tx: Db, organizationId: string, branches: Array<"AUTOS" | "SALUD">, range: DashboardRange) {
    // Secuencial, no Promise.all: `tx` es una transacción sobre una única
    // conexión — lanzar varias queries a la vez en la misma conexión es
    // comportamiento deprecado del driver `pg` (avisa en consola y dejará
    // de funcionar en pg@9), aunque hoy "funcione" por casualidad.
    const quotesByStatus = await tx
      .select({ status: quotes.status, total: count() })
      .from(quotes)
      .where(
        and(
          eq(quotes.organizationId, organizationId),
          inArray(quotes.branch, branches),
          gte(quotes.createdAt, range.start),
          lt(quotes.createdAt, range.end),
        ),
      )
      .groupBy(quotes.status);

    const quotesByBranch = await tx
      .select({ branch: quotes.branch, total: count() })
      .from(quotes)
      .where(
        and(
          eq(quotes.organizationId, organizationId),
          inArray(quotes.branch, branches),
          gte(quotes.createdAt, range.start),
          lt(quotes.createdAt, range.end),
        ),
      )
      .groupBy(quotes.branch);

    const policyStats = await tx
      .select({
        lifecycleStatus: policies.lifecycleStatus,
        total: count(),
        primaCents: sum(policies.premiumCents),
      })
      .from(policies)
      .where(
        and(
          eq(policies.organizationId, organizationId),
          inArray(policies.branch, branches),
          gte(policies.createdAt, range.start),
          lt(policies.createdAt, range.end),
        ),
      )
      .groupBy(policies.lifecycleStatus);

    const comisionesStats = await tx
      .select({ status: commissions.status, total: count(), montoCents: sum(commissions.amountCents) })
      .from(commissions)
      .innerJoin(policies, eq(policies.id, commissions.policyId))
      .where(
        and(
          eq(commissions.organizationId, organizationId),
          inArray(policies.branch, branches),
          gte(policies.createdAt, range.start),
          lt(policies.createdAt, range.end),
        ),
      )
      .groupBy(commissions.status);

    // `claims.branch` es columna propia (no siempre hay policyId — un
    // siniestro reportado sin vincular a una póliza de Cartera es un caso
    // real y frecuente, ver claims.policyId "solo si no hay policyId" en
    // el schema) — un innerJoin a policies acá dejaba FUERA del dashboard
    // justo a esos, que son la mayoría. BUG REAL, encontrado porque el
    // dashboard decía "sin datos" con 23 siniestros reales ya cargados.
    // `claims` no tiene `createdAt` (no tiene timestamps) — se filtra por
    // `reportedAt`, la única fecha que tiene la tabla.
    const siniestrosByStatus = await tx
      .select({ status: claims.status, total: count(), valorCents: sum(claims.claimValueCents) })
      .from(claims)
      .where(
        and(
          eq(claims.organizationId, organizationId),
          inArray(claims.branch, branches),
          gte(claims.reportedAt, toDateStr(range.start)),
          lt(claims.reportedAt, toDateStr(range.end)),
        ),
      )
      .groupBy(claims.status);

    // Fila de KPI del mockup visual (Cotizador-Delta-MVP-visual.html,
    // ARCHITECTURE.md §26) — mismas 4 métricas, pero con números reales de
    // Postgres en vez de los datos de ejemplo de la maqueta. Sin
    // equivalente en el Excel (ver comentario de arriba), así que el corte
    // de fecha es el `range` elegido en el filtro del dashboard, no algo
    // que venga de ahí.
    const now = new Date();
    const previousRange = previousEquivalentRange(range);
    const in30Days = new Date(now);
    in30Days.setDate(in30Days.getDate() + 30);

    const [quotesThisMonth] = await tx
      .select({ total: count() })
      .from(quotes)
      .where(
        and(
          eq(quotes.organizationId, organizationId),
          inArray(quotes.branch, branches),
          gte(quotes.createdAt, range.start),
          lt(quotes.createdAt, range.end),
        ),
      );
    const [quotesLastMonth] = await tx
      .select({ total: count() })
      .from(quotes)
      .where(
        and(
          eq(quotes.organizationId, organizationId),
          inArray(quotes.branch, branches),
          gte(quotes.createdAt, previousRange.start),
          lt(quotes.createdAt, previousRange.end),
        ),
      );

    // Nueva vs Renovación (pedido de Diego, dic-2026): `policies` no tiene
    // su propio "tipo" — se deriva del `operationType` de la cotización que
    // la generó, mismo camino (policies → quoteOptions → quoteRisks →
    // quotes) que ya usa getAgentReport más abajo. Salud todavía fuerza
    // "NUEVA" siempre (health-quote.actions.ts) — sus pólizas solo van a
    // contar como nuevas hasta que ese ramo tenga flujo de renovación.
    const policiesThisMonthByType = await tx
      .select({ operationType: quotes.operationType, total: count() })
      .from(policies)
      .innerJoin(quoteOptions, eq(quoteOptions.id, policies.quoteOptionId))
      .innerJoin(quoteRisks, eq(quoteRisks.id, quoteOptions.quoteRiskId))
      .innerJoin(quotes, eq(quotes.id, quoteRisks.quoteId))
      .where(
        and(
          eq(policies.organizationId, organizationId),
          inArray(policies.branch, branches),
          gte(policies.createdAt, range.start),
          lt(policies.createdAt, range.end),
        ),
      )
      .groupBy(quotes.operationType);
    const policiesLastMonthByType = await tx
      .select({ operationType: quotes.operationType, total: count() })
      .from(policies)
      .innerJoin(quoteOptions, eq(quoteOptions.id, policies.quoteOptionId))
      .innerJoin(quoteRisks, eq(quoteRisks.id, quoteOptions.quoteRiskId))
      .innerJoin(quotes, eq(quotes.id, quoteRisks.quoteId))
      .where(
        and(
          eq(policies.organizationId, organizationId),
          inArray(policies.branch, branches),
          gte(policies.createdAt, previousRange.start),
          lt(policies.createdAt, previousRange.end),
        ),
      )
      .groupBy(quotes.operationType);

    const countByType = (rows: Array<{ operationType: string; total: number }>, type: "NUEVA" | "RENOVACION") =>
      rows.find((r) => r.operationType === type)?.total ?? 0;

    const [renovacionesProximas] = await tx
      .select({ total: count() })
      .from(policies)
      .where(
        and(
          eq(policies.organizationId, organizationId),
          inArray(policies.branch, branches),
          eq(policies.lifecycleStatus, "VIGENTE"),
          gte(policies.endsAt, toDateStr(now)),
          lte(policies.endsAt, toDateStr(in30Days)),
        ),
      );

    // `commissions` no tiene su propia fecha (EXCEL-AUDIT.md §2.5) — se usa
    // la fecha de la póliza que la generó, que es cuando en la práctica
    // nace la comisión.
    const [comisionThisMonth] = await tx
      .select({ total: sum(commissions.amountCents) })
      .from(commissions)
      .innerJoin(policies, eq(policies.id, commissions.policyId))
      .where(
        and(
          eq(commissions.organizationId, organizationId),
          inArray(policies.branch, branches),
          gte(policies.createdAt, range.start),
          lt(policies.createdAt, range.end),
        ),
      );
    const [comisionLastMonth] = await tx
      .select({ total: sum(commissions.amountCents) })
      .from(commissions)
      .innerJoin(policies, eq(policies.id, commissions.policyId))
      .where(
        and(
          eq(commissions.organizationId, organizationId),
          inArray(policies.branch, branches),
          gte(policies.createdAt, previousRange.start),
          lt(policies.createdAt, previousRange.end),
        ),
      );

    const quotesTotal = quotesByStatus.reduce((sum, r) => sum + r.total, 0);
    // Toda póliza (vigente o cancelada) implica que la cotización llegó a
    // emitirse — la cancelación es un evento posterior, no anula el hecho.
    const policiesEmitidas = policyStats.reduce((sum, r) => sum + r.total, 0);
    const conversionRate = quotesTotal > 0 ? policiesEmitidas / quotesTotal : 0;

    return {
      quotes: { total: quotesTotal, byStatus: quotesByStatus, byBranch: quotesByBranch },
      conversion: { quotesTotal, policiesEmitidas, rate: conversionRate },
      cartera: {
        vigentes: policyStats.find((r) => r.lifecycleStatus === "VIGENTE")?.total ?? 0,
        // Una cancelación pedida (aún sin confirmar por la aseguradora) ya cuenta como cancelada.
        canceladas: policyStats
          .filter((r) => r.lifecycleStatus === "CANCELADA" || r.lifecycleStatus === "CANCELACION_PENDIENTE")
          .reduce((sum, r) => sum + r.total, 0),
        primaVigenteCents: Number(policyStats.find((r) => r.lifecycleStatus === "VIGENTE")?.primaCents ?? 0),
      },
      comisiones: {
        pendienteCents: Number(comisionesStats.find((r) => r.status === "PENDIENTE")?.montoCents ?? 0),
        comisionadaCents: Number(comisionesStats.find((r) => r.status === "COMISIONADA")?.montoCents ?? 0),
      },
      siniestros: {
        byStatus: siniestrosByStatus,
        valorTotalCents: siniestrosByStatus.reduce((sum, r) => sum + Number(r.valorCents ?? 0), 0),
      },
      monthly: {
        quotes: { total: quotesThisMonth.total, deltaPercent: monthOverMonth(quotesThisMonth.total, quotesLastMonth.total) },
        policiesNuevas: {
          total: countByType(policiesThisMonthByType, "NUEVA"),
          deltaPercent: monthOverMonth(countByType(policiesThisMonthByType, "NUEVA"), countByType(policiesLastMonthByType, "NUEVA")),
        },
        policiesRenovaciones: {
          total: countByType(policiesThisMonthByType, "RENOVACION"),
          deltaPercent: monthOverMonth(
            countByType(policiesThisMonthByType, "RENOVACION"),
            countByType(policiesLastMonthByType, "RENOVACION"),
          ),
        },
        renovacionesProximas30Dias: renovacionesProximas.total,
        comisionGeneradaCents: {
          total: Number(comisionThisMonth.total ?? 0),
          deltaPercent: monthOverMonth(Number(comisionThisMonth.total ?? 0), Number(comisionLastMonth.total ?? 0)),
        },
      },
    };
  },

  /**
   * Producción por ejecutivo del rango (y ramo) — ver agent-report.ts para
   * el armado de filas; el rango de fecha es el mismo filtro global del
   * dashboard (date-range.ts), no un mes propio. Solo cuenta cotizaciones
   * que se llegaron a enviar (no BORRADOR) — confirmado con Delta: un
   * borrador sin enviar no es producción todavía. `branches` son los ramos
   * del usuario (users.branches); `params.branch` acota más, dentro de esos
   * ramos.
   */
  async getAgentReport(
    tx: Db,
    organizationId: string,
    params: { range: DashboardRange; branch?: "AUTOS" | "SALUD"; branches: Array<"AUTOS" | "SALUD"> },
  ) {
    const inMonth = and(
      eq(quotes.organizationId, organizationId),
      gte(quotes.createdAt, params.range.start),
      lt(quotes.createdAt, params.range.end),
      ne(quotes.status, "BORRADOR"),
      inArray(quotes.branch, params.branch ? [params.branch] : params.branches),
    );

    const quoted = await tx
      .select({ agentId: quotes.agentId, quotes: countDistinct(quotes.id), risks: count(quoteRisks.id) })
      .from(quotes)
      .leftJoin(quoteRisks, eq(quoteRisks.quoteId, quotes.id))
      .where(inMonth)
      .groupBy(quotes.agentId);

    const issued = await tx
      .select({
        agentId: quotes.agentId,
        convertedQuotes: countDistinct(quotes.id),
        policies: count(policies.id),
        premiumCents: sum(policies.premiumCents),
      })
      .from(policies)
      .innerJoin(quoteOptions, eq(quoteOptions.id, policies.quoteOptionId))
      .innerJoin(quoteRisks, eq(quoteRisks.id, quoteOptions.quoteRiskId))
      .innerJoin(quotes, eq(quotes.id, quoteRisks.quoteId))
      .where(and(inMonth, eq(policies.isVoid, false)))
      .groupBy(quotes.agentId);

    const agentIds = quoted.map((r) => r.agentId);
    const agents = agentIds.length
      ? await tx.select({ id: users.id, fullName: users.fullName }).from(users).where(inArray(users.id, agentIds))
      : [];

    return buildAgentReport(
      quoted,
      issued.map((r) => ({ ...r, premiumCents: Number(r.premiumCents ?? 0) })),
      new Map(agents.map((a) => [a.id, a.fullName])),
    );
  },
};
