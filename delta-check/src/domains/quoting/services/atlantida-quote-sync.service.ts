import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { insurers } from "@/db/schema/catalog";
import { quoteInsurerSettings, quoteOptions, quoteRisks, quotes } from "@/db/schema/quoting";
import { clients, vehicles } from "@/db/schema/clients";
import { AtlantidaQuoteAdapter } from "../gateways/atlantida/atlantida-quote.adapter";
import type { AtlantidaQuoteRequest, AtlantidaQuoteResult } from "../gateways/atlantida/atlantida.types";
import { comparisonService } from "./comparison.service";
import { agentFacingMessage } from "./insurer-error-message";

export type AtlantidaSyncRiskResult = {
  riskNumber: number;
  status: "QUOTED" | "INELIGIBLE" | "ERROR" | "NOT_CONFIGURED";
  message?: string;
};

export type AtlantidaSyncResult = {
  anyQuoted: boolean;
  risks: AtlantidaSyncRiskResult[];
};

const adapter = new AtlantidaQuoteAdapter();

function resultMessage(result: AtlantidaQuoteResult): string | undefined {
  switch (result.status) {
    case "NOT_CONFIGURED":
      return "Atlántida no está configurado en este ambiente";
    case "INELIGIBLE":
      return result.reason;
    case "ERROR":
      return `${result.step}: ${result.message}`;
    default:
      return undefined;
  }
}

/**
 * Orquesta "Obtener planes Atlántida" para todos los riesgos de una
 * cotización de Autos — un llamado por riesgo en paralelo. Solo modalidad
 * ANUAL y solo vehículos usados por placa (ver atlantida.types.ts). Nunca
 * todo-o-nada: cada riesgo que falla queda reportado con su motivo propio.
 */
export const atlantidaQuoteSyncService = {
  async sync(tx: Db, quoteId: string): Promise<AtlantidaSyncResult> {
    const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
    if (!quote) throw new Error("Cotización no encontrada");
    if (quote.modality !== "ANUAL") return { anyQuoted: false, risks: [] };

    const [insurer] = await tx.select().from(insurers).where(eq(insurers.code, "ATLANTIDA")).limit(1);
    if (!insurer) return { anyQuoted: false, risks: [] };

    const [client] = await tx.select().from(clients).where(eq(clients.id, quote.clientId)).limit(1);
    if (!client) throw new Error("Cliente no encontrado");

    const risks = await tx
      .select({
        id: quoteRisks.id,
        riskNumber: quoteRisks.riskNumber,
        insuredValueCents: quoteRisks.insuredValueCents,
        plate: vehicles.plate,
        commercialValueCents: vehicles.commercialValueCents,
      })
      .from(quoteRisks)
      .innerJoin(vehicles, eq(vehicles.id, quoteRisks.vehicleId))
      .where(eq(quoteRisks.quoteId, quoteId));

    if (!risks.length) return { anyQuoted: false, risks: [] };

    const [settings] = await tx
      .select({ coverageType: quoteInsurerSettings.coverageType })
      .from(quoteInsurerSettings)
      .where(and(eq(quoteInsurerSettings.quoteId, quoteId), eq(quoteInsurerSettings.insurerId, insurer.id)))
      .limit(1);
    const coverageType = settings?.coverageType ?? "TODO_RIESGO";

    const options = await tx
      .select({ id: quoteOptions.id, quoteRiskId: quoteOptions.quoteRiskId })
      .from(quoteOptions)
      .where(
        and(
          inArray(
            quoteOptions.quoteRiskId,
            risks.map((r) => r.id),
          ),
          eq(quoteOptions.insurerId, insurer.id),
        ),
      );

    const riskResults = await Promise.all(
      risks.map(async (risk): Promise<AtlantidaSyncRiskResult> => {
        const request: AtlantidaQuoteRequest = {
          client: {
            documentType: client.documentType ?? "CEDULA",
            documentNumber: client.documentNumber ?? "",
            personType: client.personType,
          },
          vehicle: { plate: risk.plate },
          insuredValueCents: risk.insuredValueCents ?? risk.commercialValueCents,
          coverageType,
        };

        const result = await adapter.quote(request);
        if (result.status !== "QUOTED") {
          return { riskNumber: risk.riskNumber, status: result.status, message: resultMessage(result) };
        }

        const option = options.find((o) => o.quoteRiskId === risk.id);
        if (!option) {
          return { riskNumber: risk.riskNumber, status: "ERROR", message: "No existe la fila de prima para este riesgo (inconsistencia interna)" };
        }

        await comparisonService.setManualPremium(tx, option.id, result.netPremiumCents, { source: "API", rawResponse: result.raw });
        return { riskNumber: risk.riskNumber, status: "QUOTED" };
      }),
    );

    const anyQuoted = riskResults.some((r) => r.status === "QUOTED");
    // Mismo criterio que equisuiza/generali-quote-sync.service.ts: si no se
    // cotizaron TODOS los riesgos, se oculta la columna completa en vez de
    // mezclar precios parciales con mensajes de error.
    const allQuoted = riskResults.length > 0 && riskResults.every((r) => r.status === "QUOTED");
    const blockingResult = riskResults.find((r) => r.status !== "QUOTED");
    const apiBlockReason = allQuoted
      ? null
      : blockingResult
        ? agentFacingMessage("ATLANTIDA", blockingResult.status, blockingResult.message)
        : "Atlántida no pudo cotizar todos los riesgos";
    await tx
      .update(quoteInsurerSettings)
      .set({
        apiBlocked: !allQuoted,
        apiBlockReason,
        ...(allQuoted ? { included: true } : {}),
      })
      .where(and(eq(quoteInsurerSettings.quoteId, quoteId), eq(quoteInsurerSettings.insurerId, insurer.id)));

    return { anyQuoted, risks: riskResults };
  },
};
