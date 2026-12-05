import { env } from "@/lib/env";
import { checkEquisuizaEligibility } from "./equisuiza-eligibility";
import {
  buildActivePolicyQuery,
  buildBlacklistRequest,
  buildClientInfoRequest,
  buildFinalPremiumRequest,
  buildRateRequest,
  buildRiskRequest,
  buildVehicleInfoQuery,
} from "./equisuiza-request-builder";
import type {
  EquisuizaQuoteRequest,
  EquisuizaQuoteResult,
  EquisuizaRawTrace,
  EquisuizaRiskResponse,
  EquisuizaVehicleInfoResponse,
} from "./equisuiza.types";

const TIMEOUT_MS = 10_000;

/**
 * Cliente HTTP mínimo contra el API Manager de Equisuiza — mismo patrón de
 * timeout que `EcuadorApiPlateLookupAdapter`, pero con el header propio de
 * Equisuiza (`Ocp-Apim-Subscription-Key`, Azure API Management) en vez de
 * `Authorization: Bearer`.
 */
async function callEquisuiza(
  path: string,
  options: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string> },
): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  const url = new URL(`${env.EQUISUIZA_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: options.method,
      headers: {
        "Ocp-Apim-Subscription-Key": env.EQUISUIZA_SUBSCRIPTION_KEY ?? "",
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: options.method === "POST" ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    const data = text ? safeJsonParse(text) : null;

    if (!res.ok) return { ok: false, message: `Equisuiza respondió ${res.status} en ${path}` };
    return { ok: true, data };
  } catch (err) {
    const message = err instanceof Error && err.name === "AbortError" ? `Equisuiza no respondió a tiempo (${path})` : `No se pudo contactar a Equisuiza (${path})`;
    return { ok: false, message };
  } finally {
    clearTimeout(timeout);
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Busca el primer campo presente de una lista de nombres candidatos — ver notas de "TODO(equisuiza)" en cada parser abajo. */
function pickNumericField(raw: unknown, candidates: string[]): number | null {
  if (typeof raw !== "object" || raw === null) return null;
  for (const key of candidates) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "number") return value;
    if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) return Number(value);
  }
  return null;
}

/**
 * Confirmado contra una respuesta real de staging (2026-12-05, cliente
 * real): `{"error":0,"mensaje":"","respuesta":false}` — `respuesta` es el
 * campo real (`true` = está en listas negras), no estaba en el Postman. Se
 * dejan los nombres viejos (`bloqueado`/etc.) como respaldo defensivo por si
 * algún otro ambiente responde distinto. **Sigue fallando cerrado**: si no
 * reconoce ningún campo, trata la respuesta como no concluyente y el
 * llamador la bloquea igual (el riesgo de cumplimiento de equivocarse en
 * sentido contrario es mucho mayor que perder esta cotización puntual).
 */
function parseBlacklistResponse(raw: unknown): "CLEAR" | "BLOCKED" | "UNKNOWN" {
  if (typeof raw !== "object" || raw === null) return "UNKNOWN";
  const obj = raw as Record<string, unknown>;
  if (typeof obj.respuesta === "boolean") return obj.respuesta ? "BLOCKED" : "CLEAR";
  for (const key of ["bloqueado", "enListaNegra", "listaNegra", "esListaNegra"]) {
    if (typeof obj[key] === "boolean") return obj[key] ? "BLOCKED" : "CLEAR";
  }
  if (typeof obj.codigo === "number") return obj.codigo === 0 ? "CLEAR" : "UNKNOWN";
  return "UNKNOWN";
}

/** FRISS/Antifraude — único response confirmado campo a campo (ver equisuiza.types.ts). */
function parseRiskResponse(raw: unknown): EquisuizaRiskResponse | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.descripcion !== "string") return null;
  return raw as EquisuizaRiskResponse;
}

/**
 * Confirmado contra una respuesta real de staging (placa real, 2026-12-05):
 * ver doc de `EquisuizaVehicleInfoResponse`. `codigo !== 200` o `data` nulo
 * (placa no registrada en el sistema de Equisuiza) significa que no hay con
 * qué calcular la tasa para este vehículo.
 */
function parseVehicleInfoResponse(raw: unknown): { codMarca: string; codModeloBase: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const response = raw as EquisuizaVehicleInfoResponse;
  if (response.codigo !== 200 || !response.data) return null;
  const { cod_marca: codMarca, cod_modelo: codModeloBase } = response.data;
  if (typeof codMarca !== "string" || typeof codModeloBase !== "string") return null;
  return { codMarca, codModeloBase };
}

/**
 * TODO(equisuiza): confirmar el nombre real del campo de tasa en la
 * respuesta de "f) Cálculo de Tasa" contra staging — `tasa`/`Tasa`/`rate`
 * son los candidatos más probables por convención, no una respuesta vista.
 */
function parseRateResponse(raw: unknown): number | null {
  return pickNumericField(raw, ["Tasa", "tasa", "rate", "porcentaje"]);
}

/**
 * TODO(equisuiza): confirmar los nombres reales de prima neta/total en la
 * respuesta de "g) Cotización final" contra staging — mismos candidatos
 * por convención de nombres en español que usa el resto de sus APIs.
 */
function parseFinalPremium(raw: unknown): { netPremium: number; totalPremium: number } | null {
  const netPremium = pickNumericField(raw, ["PrimaNeta", "primaNeta", "ValorPrimaNeta", "prima_neta"]);
  const totalPremium = pickNumericField(raw, ["PrimaTotal", "primaTotal", "ValorPrimaTotal", "prima_total", "Total"]);
  if (netPremium == null || totalPremium == null) return null;
  return { netPremium, totalPremium };
}

/**
 * Orquesta la cadena completa de Equisuiza para un riesgo de Autos:
 * a) Información Cliente → b) Listas Negras → c) Póliza vigente (opcional,
 * informativo) → d) Información de Vehículo (**obligatorio**: es la fuente
 * del catálogo marca/modelo por placa — `CodMarca`/`CodModeloBase` para el
 * paso f, no un catálogo estático) → e) Antifraude (semáforo, solo VERDE
 * continúa) → f) Tasa comercial → g) Prima final.
 *
 * Nunca lanza — cualquier corte del flujo (no elegible, lista negra,
 * semáforo no verde, error de red/parseo) vuelve como un `status` distinto
 * de "QUOTED", para que el llamador decida qué mostrar sin try/catch.
 */
export class EquisuizaQuoteAdapter {
  async quote(input: EquisuizaQuoteRequest): Promise<EquisuizaQuoteResult> {
    if (!env.EQUISUIZA_SUBSCRIPTION_KEY) return { status: "NOT_CONFIGURED" };

    const eligibility = checkEquisuizaEligibility(input);
    if (!eligibility.eligible) return { status: "INELIGIBLE", reason: eligibility.reason };

    const raw: EquisuizaRawTrace = {};

    const clientInfo = await callEquisuiza("/api/v1.1/gestioncliente/mantenimiento/cliente/consultarInformacion", {
      method: "POST",
      body: buildClientInfoRequest(input),
    });
    raw.clientInfo = clientInfo.ok ? clientInfo.data : { error: clientInfo.message };

    const blacklist = await callEquisuiza("/api/v1.1/gestioncliente/mantenimiento/gci/cliente-lista-negra-avanzado", {
      method: "POST",
      body: buildBlacklistRequest(input),
    });
    if (!blacklist.ok) return { status: "ERROR", step: "blacklist", message: blacklist.message, raw };
    raw.blacklist = blacklist.data;
    const blacklistStatus = parseBlacklistResponse(blacklist.data);
    if (blacklistStatus !== "CLEAR") {
      return blacklistStatus === "BLOCKED"
        ? { status: "BLACKLISTED", raw }
        : { status: "ERROR", step: "blacklist", message: "Respuesta de listas negras no concluyente — no se pudo confirmar, se bloquea por seguridad", raw };
    }

    const activePolicy = await callEquisuiza("/api/v1.1/gestionproductos/poliza/vehiculo/validarVigencia", {
      method: "GET",
      query: buildActivePolicyQuery(input),
    });
    raw.activePolicy = activePolicy.ok ? activePolicy.data : { error: activePolicy.message };

    const vehicleInfo = await callEquisuiza("/api/v1.1/gestionproductos/objetoasegurable/vehiculo/datosVehiculo", {
      method: "GET",
      query: buildVehicleInfoQuery(input),
    });
    if (!vehicleInfo.ok) return { status: "ERROR", step: "vehicleInfo", message: vehicleInfo.message, raw };
    raw.vehicleInfo = vehicleInfo.data;
    const catalogCodes = parseVehicleInfoResponse(vehicleInfo.data);
    if (!catalogCodes) {
      return {
        status: "ERROR",
        step: "vehicleInfo",
        message: "Equisuiza no tiene datos de catálogo (marca/modelo) registrados para esta placa",
        raw,
      };
    }

    const risk = await callEquisuiza("/api/v1/gestionadministrativafinanciera/riesgos/friss/ObtenerScore", {
      method: "POST",
      body: buildRiskRequest(input),
    });
    if (!risk.ok) return { status: "ERROR", step: "risk", message: risk.message, raw };
    const riskResponse = parseRiskResponse(risk.data);
    if (!riskResponse) return { status: "ERROR", step: "risk", message: "Respuesta de antifraude con formato inesperado", raw };
    raw.risk = riskResponse;
    if (riskResponse.descripcion !== "VERDE") {
      const semaphore = riskResponse.descripcion === "ROJO" ? "ROJO" : "NARANJA";
      return { status: "RISK_BLOCKED", semaphore, message: riskResponse.mensaje || "Semáforo de riesgo no autoriza continuar", raw };
    }

    const rate = await callEquisuiza("/api/v1/gestionproductos/poliza/cotizacion/calculo/tasa-comercial", {
      method: "POST",
      body: buildRateRequest(input, catalogCodes),
    });
    if (!rate.ok) return { status: "ERROR", step: "rate", message: rate.message, raw };
    raw.rate = rate.data;
    const ratePercent = parseRateResponse(rate.data);
    if (ratePercent == null) return { status: "ERROR", step: "rate", message: "Respuesta de tasa comercial con formato inesperado", raw };

    const finalPremium = await callEquisuiza("/api/v1/gestionproductos/poliza/cotizacion/calculo/primas", {
      method: "POST",
      body: buildFinalPremiumRequest(input, ratePercent),
    });
    if (!finalPremium.ok) return { status: "ERROR", step: "finalPremium", message: finalPremium.message, raw };
    raw.finalPremium = finalPremium.data;
    const premium = parseFinalPremium(finalPremium.data);
    if (!premium) return { status: "ERROR", step: "finalPremium", message: "Respuesta de prima final con formato inesperado", raw };

    return {
      status: "QUOTED",
      netPremiumCents: Math.round(premium.netPremium * 100),
      totalPremiumCents: Math.round(premium.totalPremium * 100),
      ratePercent,
      raw,
    };
  }
}
