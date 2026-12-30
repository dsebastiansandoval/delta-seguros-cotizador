import { env } from "@/lib/env";
import { dollarsToCents } from "@/domains/shared/money";
import { checkAtlantidaEligibility } from "./atlantida-eligibility";
import { callAtlantidaAutoQuote, generateAtlantidaToken } from "./atlantida-http";
import { buildAutoQuoteRequest, planTypeFor } from "./atlantida-request-builder";
import type {
  AtlantidaAutoQuoteResponse,
  AtlantidaPlanResult,
  AtlantidaQuoteRequest,
  AtlantidaQuoteResult,
  AtlantidaRawTrace,
} from "./atlantida.types";

const NET_PREMIUM_FIELD = "Net_premium_with_commercial_discount";

function parseAutoQuoteResponse(raw: unknown): AtlantidaAutoQuoteResponse | null {
  if (!Array.isArray(raw)) return null;
  const plans = raw.filter(
    (p): p is AtlantidaPlanResult =>
      typeof p === "object" && p !== null && typeof (p as AtlantidaPlanResult).planType === "string" && Array.isArray((p as AtlantidaPlanResult).data),
  );
  return plans.length ? plans : null;
}

function netPremiumOf(plan: AtlantidaPlanResult): number | null {
  const item = plan.data.find((d) => d.name === NET_PREMIUM_FIELD);
  if (!item) return null;
  const value = Number(item.value);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Orquesta la cotización de Atlántida para un riesgo de Autos: elegibilidad
 * → `/oauth2/token` (client_credentials) →
 * `/general-services-hdi/autoQuoteLT`, pidiendo un solo plan (BASICO o FULL
 * según la cobertura, ver atlantida-request-builder.ts) para que el
 * resultado sea una sola prima comparable, igual que las demás columnas.
 *
 * Nunca lanza — cualquier corte vuelve como un `status` distinto de "QUOTED".
 */
export class AtlantidaQuoteAdapter {
  async quote(input: AtlantidaQuoteRequest): Promise<AtlantidaQuoteResult> {
    if (!env.ATLANTIDA_CLIENT_ID || !env.ATLANTIDA_CLIENT_SECRET || !env.ATLANTIDA_BROKER_RUC || !env.ATLANTIDA_BROKER_BRANCH) {
      return { status: "NOT_CONFIGURED" };
    }

    const eligibility = checkAtlantidaEligibility(input);
    if (!eligibility.eligible) return { status: "INELIGIBLE", reason: eligibility.reason };

    const tokenResult = await generateAtlantidaToken();
    if (!tokenResult.ok) return { status: "ERROR", step: "token", message: tokenResult.message };

    const raw: AtlantidaRawTrace = {};
    const response = await callAtlantidaAutoQuote(buildAutoQuoteRequest(input), tokenResult.token);
    if (!response.ok) return { status: "ERROR", step: "autoQuote", message: response.message, raw };
    raw.autoQuote = response.data;

    const plans = parseAutoQuoteResponse(response.data);
    if (!plans) return { status: "ERROR", step: "autoQuote", message: "Respuesta de Atlántida con formato inesperado", raw };

    const requestedPlan = planTypeFor(input.coverageType);
    const chosen = plans.find((p) => p.planType === requestedPlan) ?? plans[0]!;
    const netPremium = netPremiumOf(chosen);
    if (netPremium == null) {
      return { status: "ERROR", step: "autoQuote", message: `Atlántida no devolvió ${NET_PREMIUM_FIELD} para este vehículo`, raw };
    }

    return { status: "QUOTED", netPremiumCents: dollarsToCents(netPremium), planType: chosen.planType, raw };
  }
}
