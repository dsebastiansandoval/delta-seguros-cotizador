import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { insurers } from "@/db/schema/catalog";
import { quoteInsurerSettings, quoteOptions, quoteRisks, quotes } from "@/db/schema/quoting";
import { clients, vehicles } from "@/db/schema/clients";
import { dollarsToCents } from "@/domains/shared/money";
import { AigQuoteAdapter } from "../gateways/aig/aig-quote.adapter";
import type { AigKmPlan, AigPlan, AigQuoteRequest, AigQuoteResult } from "../gateways/aig/aig.types";
import { comparisonService } from "./comparison.service";

export type AigSyncRiskResult = {
  riskNumber: number;
  status: "QUOTED" | "INELIGIBLE" | "ERROR" | "NOT_CONFIGURED";
  message?: string;
};

export type AigSyncResult = {
  anyQuoted: boolean;
  risks: AigSyncRiskResult[];
};

type CoverageType = "TODO_RIESGO" | "SOLO_PERDIDA_TOTAL";

/** Nuestro modelo solo distingue 2 coberturas; AIG tiene 3 planes — "responsabilidadCivil" no tiene equivalente y se ignora a propósito. */
const PLAN_CODE_BY_COVERAGE_TYPE: Record<CoverageType, AigPlan["codigo"]> = {
  TODO_RIESGO: "fullCobertura",
  SOLO_PERDIDA_TOTAL: "perdidaTotalRC",
};

const adapter = new AigQuoteAdapter();

type RiskRow = {
  id: string;
  riskNumber: number;
  insuredValueCents: number | null;
  extrasValueCents: number | null;
  plate: string;
  brand: string;
  model: string;
  year: number;
  vehicleType: AigQuoteRequest["vehicle"]["vehicleType"];
  fuelType: AigQuoteRequest["vehicle"]["fuelType"];
  color: string | null;
  province: string | null;
  aigMarCodigoCore: number | null;
  aigModCodigoCore: number | null;
  aigCodTipoVehiculo: number | null;
  aigClase: string | null;
};

type OptionRow = { id: string; quoteRiskId: string; kmBracket: number | null };

/** Escribe la prima del plan ANUAL que coincide con el `coverageType` vigente de la columna AIG. */
async function applyAnnualResult(
  tx: Db,
  igAuto: AigPlan[] | null,
  option: OptionRow | undefined,
  coverageType: CoverageType,
): Promise<{ ok: boolean; message?: string }> {
  if (!igAuto) return { ok: false, message: "AIG no devolvió planes de iGAuto para este vehículo" };
  const planCode = PLAN_CODE_BY_COVERAGE_TYPE[coverageType];
  const plan = igAuto.find((p) => p.codigo === planCode);
  if (!plan) return { ok: false, message: `AIG no devolvió el plan "${planCode}" para este vehículo` };
  if (!option) return { ok: false, message: "No existe la fila de prima para este riesgo (inconsistencia interna)" };

  const netPremiumCents = dollarsToCents(plan.valorTotal.prima_neta_anual_full_cobertura);
  await comparisonService.setManualPremium(tx, option.id, netPremiumCents, { source: "API", rawResponse: plan });
  return { ok: true };
}

/** Escribe la prima total de cada uno de los tramos de Km que AIG haya devuelto. */
async function applyKmResult(
  tx: Db,
  km: AigKmPlan[] | null,
  riskOptions: OptionRow[],
): Promise<{ ok: boolean; message?: string }> {
  if (!km) return { ok: false, message: "AIG no devolvió planes de Kilómetros Paquete para este vehículo" };

  let written = 0;
  for (const bracket of km) {
    const kmBracket = Number(bracket.codigo);
    const option = riskOptions.find((o) => o.kmBracket === kmBracket);
    if (!option) continue;
    const totalPremiumCents = dollarsToCents(Number(bracket.valor));
    await comparisonService.setManualPremium(tx, option.id, totalPremiumCents, { source: "API", rawResponse: bracket });
    written += 1;
  }
  if (written === 0) return { ok: false, message: "AIG no devolvió tramos de Kilómetros Paquete para este vehículo" };
  return { ok: true };
}

function resultMessage(result: AigQuoteResult): string | undefined {
  switch (result.status) {
    case "NOT_CONFIGURED":
      return "AIG no está configurado en este ambiente";
    case "INELIGIBLE":
      return result.reason;
    case "ERROR":
      return `${result.step}: ${result.message}`;
    default:
      return undefined;
  }
}

/**
 * Orquesta "Obtener Planes" de AIG para todos los riesgos (vehículos) de una
 * cotización de Autos — un llamado por riesgo en paralelo (cada llamada ya
 * trae ambos productos, iGAuto y Km). Nunca todo-o-nada: cada riesgo que
 * falla queda reportado con su motivo propio, y los que sí cotizan guardan
 * su prima igual — mismo criterio que ya usa `AigQuoteAdapter` por dentro.
 */
export const aigQuoteSyncService = {
  async sync(tx: Db, quoteId: string): Promise<AigSyncResult> {
    const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
    if (!quote) throw new Error("Cotización no encontrada");

    const [insurer] = await tx.select().from(insurers).where(eq(insurers.code, "AIG")).limit(1);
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
        fuelType: vehicles.fuelType,
        color: vehicles.color,
        province: vehicles.province,
        aigMarCodigoCore: vehicles.aigMarCodigoCore,
        aigModCodigoCore: vehicles.aigModCodigoCore,
        aigCodTipoVehiculo: vehicles.aigCodTipoVehiculo,
        aigClase: vehicles.aigClase,
      })
      .from(quoteRisks)
      .innerJoin(vehicles, eq(vehicles.id, quoteRisks.vehicleId))
      .where(eq(quoteRisks.quoteId, quoteId));

    if (!risks.length) return { anyQuoted: false, risks: [] };

    let coverageType: CoverageType = "TODO_RIESGO";
    if (quote.modality === "ANUAL") {
      const [settings] = await tx
        .select({ coverageType: quoteInsurerSettings.coverageType })
        .from(quoteInsurerSettings)
        .where(and(eq(quoteInsurerSettings.quoteId, quoteId), eq(quoteInsurerSettings.insurerId, insurer.id)))
        .limit(1);
      if (settings) coverageType = settings.coverageType;
    }

    const options: OptionRow[] = await tx
      .select({ id: quoteOptions.id, quoteRiskId: quoteOptions.quoteRiskId, kmBracket: quoteOptions.kmBracket })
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
      risks.map(async (risk): Promise<AigSyncRiskResult> => {
        const request: AigQuoteRequest = {
          client: {
            documentType: client.documentType ?? "CEDULA",
            documentNumber: client.documentNumber ?? "",
            fullName: [client.firstName, client.lastName].filter(Boolean).join(" "),
            gender: client.gender,
            maritalStatus: client.maritalStatus,
            birthDate: client.birthDate,
          },
          vehicle: {
            plate: risk.plate,
            brand: risk.brand,
            model: risk.model,
            year: risk.year,
            vehicleType: risk.vehicleType,
            fuelType: risk.fuelType,
            color: risk.color,
            province: risk.province,
            cachedCatalogMatch:
              risk.aigMarCodigoCore != null && risk.aigModCodigoCore != null && risk.aigCodTipoVehiculo != null && risk.aigClase != null
                ? {
                    marCodigoCore: risk.aigMarCodigoCore,
                    modCodigoCore: risk.aigModCodigoCore,
                    modCodTipoVehiculo: risk.aigCodTipoVehiculo,
                    clase: risk.aigClase,
                  }
                : null,
          },
          insuredValueCents: risk.insuredValueCents ?? 0,
          extrasValueCents: risk.extrasValueCents ?? 0,
        };

        const result = await adapter.quote(request);
        if (result.status !== "QUOTED") {
          return { riskNumber: risk.riskNumber, status: result.status, message: resultMessage(result) };
        }

        const riskOptions = options.filter((o) => o.quoteRiskId === risk.id);
        const applied =
          quote.modality === "POR_KM"
            ? await applyKmResult(tx, result.km, riskOptions)
            : await applyAnnualResult(tx, result.igAuto, riskOptions[0], coverageType);

        return applied.ok
          ? { riskNumber: risk.riskNumber, status: "QUOTED" }
          : { riskNumber: risk.riskNumber, status: "ERROR", message: applied.message };
      }),
    );

    const anyQuoted = riskResults.some((r) => r.status === "QUOTED");
    if (anyQuoted) {
      await tx
        .update(quoteInsurerSettings)
        .set({ included: true })
        .where(and(eq(quoteInsurerSettings.quoteId, quoteId), eq(quoteInsurerSettings.insurerId, insurer.id)));
    }

    return { anyQuoted, risks: riskResults };
  },
};
