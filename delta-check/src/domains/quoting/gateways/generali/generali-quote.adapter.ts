import { env } from "@/lib/env";
import { dollarsToCents } from "@/domains/shared/money";
import { checkGeneraliEligibility } from "./generali-eligibility";
import { callGenerali, generateGeneraliToken } from "./generali-http";
import { buildTarificadorRequest } from "./generali-request-builder";
import type { GeneraliQuoteRequest, GeneraliQuoteResult, GeneraliRawTrace, GeneraliTarificadorResult } from "./generali.types";

const TODO_RIESGO_TIPO = /TODO|AMPLI|FULL|COMPLET/i;

/**
 * Lee `data.result[]` del tarificador. SIN CONFIRMAR contra una respuesta
 * real (el PDF solo trae la plantilla vacía): se exige al menos `prima` y
 * `tasa` numéricos, y se descartan filas con prima 0.
 */
export function parseTarificadorResults(raw: unknown): { results: GeneraliTarificadorResult[]; message: string | null } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = (raw as Record<string, unknown>).data;
  if (typeof data !== "object" || data === null) return null;
  const { result, message } = data as Record<string, unknown>;
  if (!Array.isArray(result)) return null;
  const results = result.filter(
    (r): r is GeneraliTarificadorResult =>
      typeof r === "object" && r !== null && typeof (r as GeneraliTarificadorResult).prima === "number" && (r as GeneraliTarificadorResult).prima > 0,
  );
  return { results, message: typeof message === "string" ? message : null };
}

/**
 * Elige la fila que corresponde a "Todo riesgo". Si hay una sola, es esa. Si
 * hay varias, la que tenga un `tipo` reconocible como todo riesgo — y si
 * ninguna lo es, NO adivina: devuelve null para que se vea el error y se
 * ajuste con la primera respuesta real (todas quedan guardadas en `raw`).
 */
export function pickTodoRiesgo(results: GeneraliTarificadorResult[]): GeneraliTarificadorResult | null {
  if (results.length === 1) return results[0]!;
  return results.find((r) => typeof r.tipo === "string" && TODO_RIESGO_TIPO.test(r.tipo)) ?? null;
}

/**
 * Orquesta la cotización de Generali para un riesgo de Autos:
 * elegibilidad → `/auth` (idToken) → `/api/v1/tarificador` (solo tarifica,
 * `grabaCotizacion: false`).
 *
 * Generali no tiene catálogo de marca/modelo por API (a diferencia de AIG y
 * Equisuiza): se manda el texto de marca/modelo/año tal cual y la placa (o
 * "S/P"). No crea cotización ni emite.
 *
 * Nunca lanza — cualquier corte vuelve como un `status` distinto de "QUOTED".
 */
export class GeneraliQuoteAdapter {
  async quote(input: GeneraliQuoteRequest): Promise<GeneraliQuoteResult> {
    if (!env.GENERALI_EMAIL || !env.GENERALI_PASSWORD || !env.GENERALI_BROKER_CODE) return { status: "NOT_CONFIGURED" };

    const eligibility = checkGeneraliEligibility(input);
    if (!eligibility.eligible) return { status: "INELIGIBLE", reason: eligibility.reason };

    const tokenResult = await generateGeneraliToken();
    if (!tokenResult.ok) return { status: "ERROR", step: "auth", message: tokenResult.message };

    const raw: GeneraliRawTrace = {};
    const response = await callGenerali("/api/v1/tarificador", buildTarificadorRequest(input), tokenResult.token);
    if (!response.ok) return { status: "ERROR", step: "tarificador", message: response.message, raw };
    raw.tarificador = response.data;

    const parsed = parseTarificadorResults(response.data);
    if (!parsed) return { status: "ERROR", step: "tarificador", message: "Respuesta del tarificador con formato inesperado", raw };
    if (!parsed.results.length) {
      return {
        status: "ERROR",
        step: "tarificador",
        message: parsed.message && parsed.message !== "Ok" ? `Generali no tarificó: ${parsed.message}` : "Generali no devolvió prima para este vehículo",
        raw,
      };
    }

    const chosen = pickTodoRiesgo(parsed.results);
    if (!chosen) {
      const tipos = parsed.results.map((r) => r.tipo).join(", ");
      return { status: "ERROR", step: "tarificador", message: `Generali devolvió varios resultados (${tipos}) y ninguno se reconoce como Todo riesgo`, raw };
    }

    return {
      status: "QUOTED",
      // SIN CONFIRMAR si `prima` es neta o total — se trata como neta (igual
      // que la prima que se digita a mano en DATOS OFERTA). Validar con la
      // primera respuesta real contra el sandbox antes de pasar a producción.
      netPremiumCents: dollarsToCents(chosen.prima),
      ratePercent: chosen.tasa,
      tipo: chosen.tipo,
      raw,
    };
  }
}
