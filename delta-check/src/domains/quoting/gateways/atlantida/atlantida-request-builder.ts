import { env } from "@/lib/env";
import { centsToDollars } from "@/domains/shared/money";
import type { AtlantidaAutoQuoteRequest, AtlantidaPlanType, AtlantidaQuoteRequest } from "./atlantida.types";

/**
 * Plan a pedir según cobertura — SIN CONFIRMAR con Atlántida, es la lectura
 * de los 2 ejemplos de respuesta del PDF (ver atlantida.types.ts): BASICO
 * solo trae pérdida total (`Coverage_premium_total_damage`/`_theft`, sin
 * `_partial_`), MEDIO/FULL agregan daño/robo parcial. Se pide FULL para
 * "Todo riesgo" (el plan más completo, comparable con las demás columnas) y
 * BASICO para "Solo pérdida total".
 */
export function planTypeFor(coverageType: AtlantidaQuoteRequest["coverageType"]): AtlantidaPlanType {
  return coverageType === "SOLO_PERDIDA_TOTAL" ? "BASICO" : "FULL";
}

export function buildAutoQuoteRequest(input: AtlantidaQuoteRequest): AtlantidaAutoQuoteRequest {
  return {
    customerIdentificationType: "C",
    customerIdentificationNumber: input.client.documentNumber,
    vehiclePlateNumber: input.vehicle.plate.replace(/[\s-]/g, "").toUpperCase(),
    vehicleAccessoriesPrice: 0,
    brokerRuc: env.ATLANTIDA_BROKER_RUC ?? "",
    brokerBranch: env.ATLANTIDA_BROKER_BRANCH ?? "",
    brokerPlanType: [planTypeFor(input.coverageType)],
    // "Valor referencial del vehículo" — se manda la suma asegurada del
    // riesgo, igual que a AIG/Generali, para que la prima sea comparable.
    brokerReferentialInsuredPrice: centsToDollars(input.insuredValueCents),
    brokerPlanTypeWithPatrimonialProtection: false,
    vehicleIdentificationType: "PLACA",
  };
}
