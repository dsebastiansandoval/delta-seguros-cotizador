import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { insurers } from "@/db/schema/catalog";
import { quoteInsurerSettings, quoteOptions, quoteRisks, quotes } from "@/db/schema/quoting";
import { clients, vehicles } from "@/db/schema/clients";
import { EquisuizaQuoteAdapter } from "../gateways/equisuiza/equisuiza-quote.adapter";
import type { EquisuizaQuoteRequest, EquisuizaQuoteResult } from "../gateways/equisuiza/equisuiza.types";
import { comparisonService } from "./comparison.service";

export type EquisuizaSyncRiskResult = {
  riskNumber: number;
  status: "QUOTED" | "INELIGIBLE" | "ERROR" | "NOT_CONFIGURED";
  message?: string;
};

export type EquisuizaSyncResult = {
  anyQuoted: boolean;
  risks: EquisuizaSyncRiskResult[];
};

const adapter = new EquisuizaQuoteAdapter();

type RiskRow = {
  id: string;
  riskNumber: number;
  insuredValueCents: number | null;
  extrasValueCents: number | null;
  plate: string;
  brand: string;
  model: string;
  year: number;
  vehicleType: EquisuizaQuoteRequest["vehicle"]["vehicleType"] | null;
  chassis: string | null;
  commercialValueCents: number;
  equisuizaCodMarca: string | null;
  equisuizaCodModeloBase: string | null;
};

function resultMessage(result: EquisuizaQuoteResult): string | undefined {
  switch (result.status) {
    case "NOT_CONFIGURED":
      return "Equisuiza no está configurado en este ambiente";
    case "INELIGIBLE":
      return result.reason;
    case "BLACKLISTED":
      return "Cliente en listas negras de Equisuiza (compliance)";
    case "RISK_BLOCKED":
      return `Semáforo de riesgo ${result.semaphore}: ${result.message}`;
    case "BELOW_MINIMUM_PREMIUM":
      return `Prima calculada (USD ${(result.totalPremiumCents / 100).toFixed(2)}) por debajo de la prima mínima de Equisuiza (USD 400)`;
    case "ERROR":
      return `${result.step}: ${result.message}`;
    default:
      return undefined;
  }
}

/**
 * Orquesta "Obtener Planes" de Equisuiza (SESA) para todos los riesgos de
 * una cotización de Autos — un llamado por riesgo. A diferencia de AIG,
 * Equisuiza solo cotiza la modalidad ANUAL y solo el producto "Todo riesgo"
 * (no tiene equivalente a Auto x Km ni a Solo pérdida total documentado),
 * así que esos dos casos se descartan antes de llamar ninguna API. Nunca
 * todo-o-nada: cada riesgo que falla queda reportado con su motivo propio.
 */
export const equisuizaQuoteSyncService = {
  async sync(tx: Db, quoteId: string): Promise<EquisuizaSyncResult> {
    const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
    if (!quote) throw new Error("Cotización no encontrada");
    if (quote.modality !== "ANUAL") return { anyQuoted: false, risks: [] };

    const [insurer] = await tx.select().from(insurers).where(eq(insurers.code, "SESA")).limit(1);
    if (!insurer) return { anyQuoted: false, risks: [] };

    const [client] = await tx.select().from(clients).where(eq(clients.id, quote.clientId)).limit(1);
    if (!client) throw new Error("Cliente no encontrado");

    const risks: RiskRow[] = await tx
      .select({
        id: quoteRisks.id,
        riskNumber: quoteRisks.riskNumber,
        insuredValueCents: quoteRisks.insuredValueCents,
        extrasValueCents: quoteRisks.extrasValueCents,
        plate: vehicles.plate,
        brand: vehicles.brand,
        model: vehicles.model,
        year: vehicles.year,
        vehicleType: vehicles.vehicleType,
        chassis: vehicles.chassis,
        commercialValueCents: vehicles.commercialValueCents,
        equisuizaCodMarca: vehicles.equisuizaCodMarca,
        equisuizaCodModeloBase: vehicles.equisuizaCodModeloBase,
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
    if (settings?.coverageType === "SOLO_PERDIDA_TOTAL") {
      return {
        anyQuoted: false,
        risks: risks.map((r) => ({
          riskNumber: r.riskNumber,
          status: "INELIGIBLE",
          message: "Equisuiza por API solo cotiza Todo riesgo",
        })),
      };
    }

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

    const results = await Promise.all(
      risks.map(async (risk): Promise<{ result: EquisuizaSyncRiskResult; blacklisted: boolean }> => {
        if (!risk.vehicleType) {
          return {
            result: { riskNumber: risk.riskNumber, status: "INELIGIBLE", message: "Falta el tipo de carrocería del vehículo (lo exige Equisuiza)" },
            blacklisted: false,
          };
        }

        const request: EquisuizaQuoteRequest = {
          client: {
            documentNumber: client.documentNumber ?? "",
            personType: client.personType,
            firstName: client.firstName,
            lastName: client.lastName,
            businessName: client.businessName,
            gender: client.gender,
            maritalStatus: client.maritalStatus,
            birthDate: client.birthDate,
            email: client.email,
            phone: client.phone,
            city: client.city,
            address: client.address,
            cachedCodEstadoCivil: client.equisuizaCodEstadoCivil,
          },
          vehicle: {
            plate: risk.plate,
            brand: risk.brand,
            model: risk.model,
            year: risk.year,
            vehicleType: risk.vehicleType,
            chassis: risk.chassis,
            cachedCatalogCodes:
              risk.equisuizaCodMarca && risk.equisuizaCodModeloBase
                ? { codMarca: risk.equisuizaCodMarca, codModeloBase: risk.equisuizaCodModeloBase }
                : null,
          },
          commercialValueCents: risk.commercialValueCents,
          insuredValueCents: risk.insuredValueCents ?? 0,
          extrasValueCents: risk.extrasValueCents ?? 0,
        };

        const result = await adapter.quote(request);
        if (result.status !== "QUOTED") {
          const isIneligibleOutcome = result.status === "BLACKLISTED" || result.status === "RISK_BLOCKED" || result.status === "BELOW_MINIMUM_PREMIUM";
          return {
            result: { riskNumber: risk.riskNumber, status: isIneligibleOutcome ? "INELIGIBLE" : result.status, message: resultMessage(result) },
            blacklisted: result.status === "BLACKLISTED",
          };
        }

        const option = options.find((o) => o.quoteRiskId === risk.id);
        if (!option) {
          return {
            result: { riskNumber: risk.riskNumber, status: "ERROR", message: "No existe la fila de prima para este riesgo (inconsistencia interna)" },
            blacklisted: false,
          };
        }

        await comparisonService.setManualPremium(tx, option.id, result.netPremiumCents, { source: "API", rawResponse: result.raw });
        return { result: { riskNumber: risk.riskNumber, status: "QUOTED" }, blacklisted: false };
      }),
    );

    const riskResults = results.map((r) => r.result);
    // Cliente en listas negras (compliance) — bloquea la aseguradora para
    // TODA la cotización, no solo este riesgo: es un dato del cliente, igual
    // para cualquier vehículo que se le cotice. Server-side, no un simple
    // checkbox: `saveConfiguration` (offer.service.ts) también lo hace valer.
    const anyBlacklisted = results.some((r) => r.blacklisted);
    const anyQuoted = riskResults.some((r) => r.status === "QUOTED");
    await tx
      .update(quoteInsurerSettings)
      .set({
        blacklisted: anyBlacklisted,
        // Listas negras manda por sobre lo que el agente ya tenía marcado;
        // fuera de eso, solo se toca `included` para prenderlo al cotizar
        // (igual que antes) — nunca se apaga solo porque esta corrida no
        // cotizó nada (el agente pudo haberlo dejado marcado a mano).
        ...(anyBlacklisted ? { included: false } : anyQuoted ? { included: true } : {}),
      })
      .where(and(eq(quoteInsurerSettings.quoteId, quoteId), eq(quoteInsurerSettings.insurerId, insurer.id)));

    return { anyQuoted, risks: riskResults };
  },
};
