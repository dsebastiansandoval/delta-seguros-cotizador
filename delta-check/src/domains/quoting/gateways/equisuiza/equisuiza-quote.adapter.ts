import { env } from "@/lib/env";
import { EQUISUIZA_VEHICLE_TYPE_CODE } from "@/domains/catalog/vehicle-types";
import { checkEquisuizaEligibility, MIN_PREMIUM_CENTS, VALUE_TOLERANCE } from "./equisuiza-eligibility";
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
  EquisuizaClientInfoResponse,
  EquisuizaQuoteRequest,
  EquisuizaQuoteResult,
  EquisuizaRawTrace,
  EquisuizaRiskResponse,
  EquisuizaVehicleInfoResponse,
} from "./equisuiza.types";

/**
 * 10s daba timeout real contra staging en "b) Listas Negras" (2026-12-11,
 * cliente real) — mismo patrón de lentitud ocasional ya visto en "f) Cálculo
 * de Tasa" (ver `RATE_TIMEOUT_MS`), así que se le da el mismo margen a todo
 * el resto de la cadena en vez de ir subiéndolo paso por paso cada vez que
 * aparezca en uno distinto.
 */
const TIMEOUT_MS = 20_000;

/**
 * Sin confirmar — es el valor del ejemplo del Postman (nunca verificado
 * contra una respuesta real; de hecho esa misma request de ejemplo traía
 * "CASADO" junto a este "1", y ya confirmamos contra staging que CASADO es
 * en realidad 2). Solo se usa cuando Equisuiza no conoce al cliente (recién
 * nuevo, nunca cotizado con ellos) y por lo tanto `clientInfo` no devuelve
 * `cli_cod_est_civil` — no hay forma de adivinar bien sin su tabla real.
 */
const DEFAULT_COD_ESTADO_CIVIL = 1;

/**
 * "f) Cálculo de Tasa" dio 54.8s en una medición puntual contra staging
 * (2026-12-05) con el timeout general de 10s, que agotaba el tiempo antes de
 * que respondiera. Pero NO es su latencia habitual: 6 llamadas seguidas
 * después, misma request, dieron 1.2-2.5s (promedio ~1.57s) — ese primer
 * 54.8s fue un caso puntual (posible cold start de su lado), no el
 * comportamiento normal del endpoint. Se le da un timeout más generoso que
 * al resto (20s, el doble de margen que al resto de la cadena) para tolerar
 * una lentitud ocasional sin hacer esperar casi un minuto en un colgado
 * real; maxDuration=60 en la página (ver page.tsx) queda como margen extra,
 * no porque se espere usarlo.
 */
const RATE_TIMEOUT_MS = 20_000;

/**
 * `cod_tipo` reales que acepta Equisuiza para cotizar por API — exactamente
 * los códigos de `EQUISUIZA_VEHICLE_TYPE_CODE` (nuestros 6 tipos). Cualquier
 * otro código (confirmado contra staging: un camión real da "84", que no es
 * ninguno de los 6) es un vehículo pesado o una moto — Equisuiza no los
 * cotiza, sin importar qué haya elegido el agente en nuestro selector de 6
 * opciones (ninguna de ellas es la correcta para ese vehículo).
 */
const ALLOWED_EQUISUIZA_COD_TIPO = new Set(Object.values(EQUISUIZA_VEHICLE_TYPE_CODE).map(String));

/**
 * Cliente HTTP mínimo contra el API Manager de Equisuiza — mismo patrón de
 * timeout que `EcuadorApiPlateLookupAdapter`, pero con el header propio de
 * Equisuiza (`Ocp-Apim-Subscription-Key`, Azure API Management) en vez de
 * `Authorization: Bearer`.
 */
async function callEquisuizaOnce(
  path: string,
  options: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string>; timeoutMs?: number },
): Promise<{ ok: true; data: unknown } | { ok: false; message: string; timedOut: boolean }> {
  const url = new URL(`${env.EQUISUIZA_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);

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

    if (!res.ok) return { ok: false, message: `Equisuiza respondió ${res.status} en ${path}`, timedOut: false };
    return { ok: true, data };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    const message = timedOut ? `Equisuiza no respondió a tiempo (${path})` : `No se pudo contactar a Equisuiza (${path})`;
    return { ok: false, message, timedOut };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Un reintento ante timeout (nunca ante un error real de negocio/HTTP) — la
 * lentitud vista contra staging (listas negras, tasa) es un cold-start
 * puntual del otro lado, no un endpoint caído: 54.8s una vez, 1.2-2.5s las 6
 * veces siguientes con la misma request (medición 2026-12-05, ver
 * `RATE_TIMEOUT_MS`). Más barato reintentar una vez que subir el timeout al
 * peor caso y arriesgar el `maxDuration=60` de la página.
 */
async function callEquisuiza(
  path: string,
  options: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string>; timeoutMs?: number },
): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  const first = await callEquisuizaOnce(path, options);
  if (first.ok || !first.timedOut) return first;
  return callEquisuizaOnce(path, options);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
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
function parseVehicleInfoResponse(
  raw: unknown,
): { codMarca: string; codModeloBase: string; codTipo: string | null; precioPromedioCents: number | null } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const response = raw as EquisuizaVehicleInfoResponse;
  if (response.codigo !== 200 || !response.data) return null;
  const { cod_marca: codMarca, cod_modelo: codModelo, cod_submodelo: codSubmodelo, cod_tipo: codTipo, preciopromedio } = response.data;
  // CodModeloBase (f) Cálculo de Tasa) es el SUBMODELO, no el modelo — confirmado
  // 2026-12-11 (plato real: cod_modelo "892" vs. cod_submodelo "229", son
  // catálogos distintos). Si por algún vehículo viejo no viene cod_submodelo,
  // se cae a cod_modelo antes que fallar el catálogo entero.
  const codModeloBase = codSubmodelo ?? codModelo;
  if (typeof codMarca !== "string" || typeof codModeloBase !== "string") return null;
  return {
    codMarca,
    codModeloBase,
    // Numérico o string según el vehículo (visto en vivo) — se normaliza a
    // string, que es como se compara contra ALLOWED_EQUISUIZA_COD_TIPO.
    codTipo: typeof codTipo === "string" ? codTipo : typeof codTipo === "number" ? String(codTipo) : null,
    precioPromedioCents: parseEquisuizaMoneyCents(preciopromedio),
  };
}

/** "14551.0000" → 1455100 centavos. `null` si no viene o no es un número válido (ver nota de `precioventa` en equisuiza.types.ts). */
function parseEquisuizaMoneyCents(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

/**
 * Las cifras de "precio de venta" que traen las APIs (Equisuiza u otra que
 * se agregue después) vienen con decimales de centavo que no aportan nada
 * como sugerencia editable (ej. $14.551 exactos) — se redondea hacia abajo
 * a la centena de dólar más cercana (ej. $14.551 → $14.500, pedido de
 * David, 2026-12-10) antes de usarse como sugerencia de Valor comercial.
 */
function roundDownToNearestHundredDollars(cents: number | null): number | null {
  if (cents === null) return null;
  return Math.floor(cents / 10_000) * 10_000;
}

/**
 * Confirmado contra una respuesta real de staging (2026-12-05, cliente
 * real): trae `cli_cod_est_civil`, `cli_nombre`, `cli_apellido1`,
 * `cli_apellido2` ya resueltos por Equisuiza para ESE cliente puntual.
 * `null` cuando no lo conocen todavía (cliente nuevo) — el llamador cae a
 * los datos de pantalla en ese caso (ver uso en `quote()`).
 *
 * Importante (regla de negocio confirmada 2026-12-11): a Listas Negras se
 * le deben mandar la cédula/nombres/apellidos que **Equisuiza** tiene
 * registrados para ese documento, no los que el agente escribió en el
 * formulario — por eso esta función se usa también para armar esa llamada,
 * no solo para el estado civil.
 */
function parseClientInfoData(raw: unknown): {
  codEstadoCivil: number | null;
  firstName: string | null;
  lastName1: string | null;
  lastName2: string | null;
  birthDate: string | null;
  city: string | null;
  address: string | null;
} | null {
  if (typeof raw !== "object" || raw === null) return null;
  const response = raw as EquisuizaClientInfoResponse;
  if (response.codigo !== 200 || !response.data) return null;
  const {
    cli_cod_est_civil: codEstadoCivil,
    cli_nombre: firstName,
    cli_apellido1: lastName1,
    cli_apellido2: lastName2,
    cli_fec_nacimiento: birthDate,
    cli_dir_ciudad: city,
    cli_dir_detalle: address,
  } = response.data;
  return {
    codEstadoCivil: typeof codEstadoCivil === "number" ? codEstadoCivil : null,
    firstName: typeof firstName === "string" ? firstName : null,
    lastName1: typeof lastName1 === "string" ? lastName1 : null,
    lastName2: typeof lastName2 === "string" ? lastName2 : null,
    birthDate: typeof birthDate === "string" ? birthDate : null,
    city: typeof city === "string" ? city : null,
    address: typeof address === "string" ? address : null,
  };
}

/**
 * Confirmado contra una respuesta real de staging (2026-12-05):
 * `{"Error":0,"Mensaje":null,"Respuesta":"0.0470"}` — la tasa viene en
 * `Respuesta`, como string, no como `Tasa`/`tasa`/`rate` (ninguno existía).
 */
function parseRateResponse(raw: unknown): number | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.Respuesta !== "string") return null;
  const value = Number(obj.Respuesta);
  return Number.isNaN(value) ? null : value;
}

/**
 * Confirmado contra una respuesta real de staging (2026-12-05): el sobre es
 * igual al de la tasa (`Error`/`Mensaje`/`Respuesta`), pero acá `Respuesta`
 * es un string con OTRO JSON adentro (doble serializado) — ahí sí vienen
 * `PrimaNeta`/`PrimaTotal` (y más datos: impuestos desglosados, coberturas,
 * etc. — no usados hoy, solo se guardan completos en `raw.finalPremium`).
 */
function parseFinalPremium(raw: unknown): { netPremium: number; totalPremium: number } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.Respuesta !== "string") return null;
  let inner: unknown;
  try {
    inner = JSON.parse(obj.Respuesta);
  } catch {
    return null;
  }
  if (typeof inner !== "object" || inner === null) return null;
  const { PrimaNeta: netPremium, PrimaTotal: totalPremium } = inner as Record<string, unknown>;
  if (typeof netPremium !== "number" || typeof totalPremium !== "number") return null;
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

    // Siempre se consulta (no se salta aunque ya tengamos `cachedCodEstadoCivil`
    // prellenado): Listas Negras exige mandarle a Equisuiza la cédula/nombres/
    // apellidos que ELLOS tienen registrados, no los de pantalla — ver
    // `parseClientInfoData`.
    const clientInfo = await callEquisuiza("/api/v1.1/gestioncliente/mantenimiento/cliente/consultarInformacion", {
      method: "POST",
      body: buildClientInfoRequest(input.client.documentNumber),
    });
    raw.clientInfo = clientInfo.ok ? clientInfo.data : { error: clientInfo.message };
    const clientData = clientInfo.ok ? parseClientInfoData(clientInfo.data) : null;
    const codEstadoCivil = clientData?.codEstadoCivil ?? input.client.cachedCodEstadoCivil ?? DEFAULT_COD_ESTADO_CIVIL;

    const blacklist = await callEquisuiza("/api/v1.1/gestioncliente/mantenimiento/gci/cliente-lista-negra-avanzado", {
      method: "POST",
      body: buildBlacklistRequest({
        documentNumber: input.client.documentNumber,
        // Si Equisuiza no conoce todavía a este cliente (clientData null —
        // cliente nuevo, nunca cotizado con ellos), no hay nada de ellos que
        // usar: se cae a lo que el agente escribió en pantalla.
        firstName: clientData?.firstName ?? input.client.firstName ?? "",
        lastName1: clientData?.lastName1 ?? input.client.lastName ?? "",
        lastName2: clientData?.lastName2 ?? "",
      }),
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

    // El caché solo sirve si trae AMBOS campos que este bloque necesita — un
    // vehículo prellenado antes de que `codTipo`/`cachedPrecioPromedioCents`
    // existieran como columnas (sesión 2026-12-11) tendría el primero en
    // `null`, y el chequeo de pesados/motos de abajo lo dejaría pasar sin
    // validar nada. Si falta cualquiera de los dos, se descarta el caché
    // entero y se vuelve a llamar — más seguro que confiar a medias.
    let catalogCodes: { codMarca: string; codModeloBase: string; codTipo: string | null; precioPromedioCents: number | null } | null =
      input.vehicle.cachedCatalogCodes?.codTipo && input.vehicle.cachedPrecioPromedioCents
        ? { ...input.vehicle.cachedCatalogCodes, precioPromedioCents: input.vehicle.cachedPrecioPromedioCents }
        : null;
    if (!catalogCodes) {
      const vehicleInfo = await callEquisuiza("/api/v1.1/gestionproductos/objetoasegurable/vehiculo/datosVehiculo", {
        method: "GET",
        query: buildVehicleInfoQuery(input.vehicle.plate),
      });
      if (!vehicleInfo.ok) return { status: "ERROR", step: "vehicleInfo", message: vehicleInfo.message, raw };
      raw.vehicleInfo = vehicleInfo.data;
      catalogCodes = parseVehicleInfoResponse(vehicleInfo.data);
      if (!catalogCodes) {
        return {
          status: "ERROR",
          step: "vehicleInfo",
          message: "Equisuiza no tiene datos de catálogo (marca/modelo) registrados para esta placa",
          raw,
        };
      }
    }

    // Vehículo pesado/moto — Equisuiza no los cotiza, sin importar qué tipo
    // de los 6 eligió el agente (ver ALLOWED_EQUISUIZA_COD_TIPO). Se corta
    // acá, antes de gastar la llamada de Riesgo/Tasa. Falla cerrado (mismo
    // criterio que listas negras): si ni siquiera una respuesta fresca de
    // Equisuiza trae `cod_tipo`, no se puede confirmar que sea un tipo
    // permitido, así que no se asume que sí lo es.
    if (!catalogCodes.codTipo) {
      return {
        status: "INELIGIBLE",
        reason: "Equisuiza no devolvió el tipo de vehículo — no se puede confirmar que sea un tipo permitido",
      };
    }
    if (!ALLOWED_EQUISUIZA_COD_TIPO.has(catalogCodes.codTipo)) {
      return {
        status: "INELIGIBLE",
        reason: "Equisuiza no cotiza este tipo de vehículo (pesado o moto, fuera de los tipos permitidos)",
      };
    }

    // Tolerancia ±15% real — contra `preciopromedio` de Equisuiza, no contra
    // el "Valor comercial" que el agente pudo haber editado en pantalla (ver
    // nota de `preciopromedio` en equisuiza.types.ts). El chequeo de
    // `checkEquisuizaEligibility` de arriba sigue sirviendo de filtro rápido
    // previo (antes de llamar nada), este es el que manda cuando ya se sabe.
    if (catalogCodes.precioPromedioCents) {
      const minAllowed = catalogCodes.precioPromedioCents * (1 - VALUE_TOLERANCE);
      const maxAllowed = catalogCodes.precioPromedioCents * (1 + VALUE_TOLERANCE);
      if (input.insuredValueCents < minAllowed || input.insuredValueCents > maxAllowed) {
        return { status: "INELIGIBLE", reason: "Suma asegurada fuera del ±15% del precio promedio de Equisuiza para este vehículo" };
      }
    }

    const risk = await callEquisuiza("/api/v1/gestionadministrativafinanciera/riesgos/friss/ObtenerScore", {
      method: "POST",
      body: buildRiskRequest(input, clientData),
    });
    if (!risk.ok) return { status: "ERROR", step: "risk", message: risk.message, raw };
    const riskResponse = parseRiskResponse(risk.data);
    if (!riskResponse) return { status: "ERROR", step: "risk", message: "Respuesta de antifraude con formato inesperado", raw };
    raw.risk = riskResponse;
    if (riskResponse.descripcion !== "VERDE") {
      const semaphore = riskResponse.descripcion === "ROJO" ? "ROJO" : "NARANJA";
      return {
        status: "RISK_BLOCKED",
        semaphore,
        message: riskResponse.str_retorno || "Semáforo de riesgo no autoriza continuar",
        raw,
      };
    }

    const rate = await callEquisuiza("/api/v1/gestionproductos/poliza/cotizacion/calculo/tasa-comercial", {
      method: "POST",
      body: buildRateRequest(input, catalogCodes, codEstadoCivil),
      timeoutMs: RATE_TIMEOUT_MS,
    });
    if (!rate.ok) return { status: "ERROR", step: "rate", message: rate.message, raw };
    raw.rate = rate.data;
    const ratePercent = parseRateResponse(rate.data);
    if (ratePercent == null) return { status: "ERROR", step: "rate", message: "Respuesta de tasa comercial con formato inesperado", raw };
    // "g) Cotización Final" se le manda a Equisuiza redondeada a 4 decimales
    // (confirmado 2026-12-11) — la respuesta de "f" ya suele venir así
    // ("0.0470"), pero se redondea igual por si no.
    const roundedRatePercent = Math.round(ratePercent * 10_000) / 10_000;

    const finalPremium = await callEquisuiza("/api/v1/gestionproductos/poliza/cotizacion/calculo/primas", {
      method: "POST",
      body: buildFinalPremiumRequest(input, roundedRatePercent),
    });
    if (!finalPremium.ok) return { status: "ERROR", step: "finalPremium", message: finalPremium.message, raw };
    raw.finalPremium = finalPremium.data;
    const premium = parseFinalPremium(finalPremium.data);
    if (!premium) return { status: "ERROR", step: "finalPremium", message: "Respuesta de prima final con formato inesperado", raw };

    const totalPremiumCents = Math.round(premium.totalPremium * 100);
    if (totalPremiumCents < MIN_PREMIUM_CENTS) return { status: "BELOW_MINIMUM_PREMIUM", totalPremiumCents, raw };

    return {
      status: "QUOTED",
      netPremiumCents: Math.round(premium.netPremium * 100),
      totalPremiumCents,
      ratePercent: roundedRatePercent,
      raw,
    };
  }
}

export type EquisuizaLookupResult<T> =
  | { status: "NOT_CONFIGURED" }
  | { status: "NOT_FOUND" }
  | { status: "ERROR"; message: string }
  | ({ status: "FOUND" } & T);

/**
 * Prellenado de "Nueva cotización" (ver useEquisuizaVehicleLookup.ts /
 * lookup.actions.ts) — mismo paso d) que usa `EquisuizaQuoteAdapter`, pero
 * suelto para poder llamarlo apenas se tiene la placa, antes de que exista
 * una cotización. Nunca dispara nada más de la cadena (sin listas negras,
 * sin antifraude) — solo esta consulta informativa.
 *
 * `color`/`year` se bloquean igual que marca/modelo (mismo criterio: dato
 * de catálogo de ESE vehículo puntual, no algo que el agente deba inventar);
 * `suggestedCommercialValueCents` (de `precioventa`, confirmado por Danilo
 * como la referencia oficial — ver nota en equisuiza.types.ts) NUNCA se
 * bloquea — solo sugiere: alimenta la tolerancia ±15% de Equisuiza, pero el
 * agente puede necesitar ajustarlo.
 */
export async function lookupEquisuizaVehicleCatalog(plate: string): Promise<
  EquisuizaLookupResult<{
    marca: string;
    modelo: string;
    codMarca: string;
    codModeloBase: string;
    codTipo: string | null;
    color: string | null;
    year: number | null;
    suggestedCommercialValueCents: number | null;
    precioPromedioCents: number | null;
  }>
> {
  if (!env.EQUISUIZA_SUBSCRIPTION_KEY) return { status: "NOT_CONFIGURED" };

  const vehicleInfo = await callEquisuiza("/api/v1.1/gestionproductos/objetoasegurable/vehiculo/datosVehiculo", {
    method: "GET",
    query: buildVehicleInfoQuery(plate),
  });
  if (!vehicleInfo.ok) return { status: "ERROR", message: vehicleInfo.message };

  const codes = parseVehicleInfoResponse(vehicleInfo.data);
  const data = (vehicleInfo.data as EquisuizaVehicleInfoResponse | null)?.data;
  if (!codes || !data) return { status: "NOT_FOUND" };

  const year = data.anio ? Number.parseInt(data.anio, 10) : NaN;

  return {
    status: "FOUND",
    marca: data.marca,
    modelo: data.modelo,
    codMarca: codes.codMarca,
    codModeloBase: codes.codModeloBase,
    codTipo: codes.codTipo,
    color: data.color ?? null,
    year: Number.isFinite(year) ? year : null,
    // `preciopromedio`, no `precioventa` — ver nota en equisuiza.types.ts.
    suggestedCommercialValueCents: roundDownToNearestHundredDollars(codes.precioPromedioCents),
    precioPromedioCents: codes.precioPromedioCents,
  };
}

/** "CASADO"/"DIVORCIADO"/"SOLTERO"/"VIUDO" coinciden tal cual; "UNION LIBRE" es nuestro UNION_DE_HECHO — mismo mapeo que maritalStatusForRisk en equisuiza-request-builder.ts, pero a la inversa. */
function maritalStatusFromEquisuiza(text: string | undefined): EquisuizaQuoteRequest["client"]["maritalStatus"] {
  if (text === "UNION LIBRE") return "UNION_DE_HECHO";
  if (text === "CASADO" || text === "DIVORCIADO" || text === "SOLTERO" || text === "VIUDO") return text;
  return null;
}

function genderFromEquisuiza(text: string | undefined): EquisuizaQuoteRequest["client"]["gender"] {
  if (text === "M") return "MASCULINO";
  if (text === "F") return "FEMENINO";
  return null;
}

/**
 * Mismo criterio que lookupEquisuizaVehicleCatalog, para "a) Información
 * Cliente" por cédula/RUC — además del estado civil (código, para
 * CodEstadoCivil), trae identidad (nombre/apellidos/fecha de nacimiento),
 * ciudad/dirección y estado civil/género en texto, para prellenar/sugerir
 * esos campos del formulario cuando Equisuiza participa (ver
 * useEquisuizaClientLookup.ts). Cada campo viene `null` individualmente si
 * no vino en la respuesta — no todo o nada.
 */
export async function lookupEquisuizaClientInfo(documentNumber: string): Promise<
  EquisuizaLookupResult<{
    codEstadoCivil: number;
    firstName: string | null;
    lastName: string | null;
    birthDate: string | null;
    city: string | null;
    address: string | null;
    maritalStatus: EquisuizaQuoteRequest["client"]["maritalStatus"];
    gender: EquisuizaQuoteRequest["client"]["gender"];
  }>
> {
  if (!env.EQUISUIZA_SUBSCRIPTION_KEY) return { status: "NOT_CONFIGURED" };

  const clientInfo = await callEquisuiza("/api/v1.1/gestioncliente/mantenimiento/cliente/consultarInformacion", {
    method: "POST",
    body: buildClientInfoRequest(documentNumber),
  });
  if (!clientInfo.ok) return { status: "ERROR", message: clientInfo.message };

  const codEstadoCivil = parseClientInfoData(clientInfo.data)?.codEstadoCivil ?? null;
  if (codEstadoCivil == null) return { status: "NOT_FOUND" };

  const data = (clientInfo.data as EquisuizaClientInfoResponse).data!;
  const lastName = [data.cli_apellido1, data.cli_apellido2].filter(Boolean).join(" ") || null;
  return {
    status: "FOUND",
    codEstadoCivil,
    firstName: data.cli_nombre ?? null,
    lastName,
    // cli_fec_nacimiento viene "1987-02-26T10:00:00+00:00" — solo se usa la fecha, como el resto del formulario (YYYY-MM-DD).
    birthDate: data.cli_fec_nacimiento ? data.cli_fec_nacimiento.slice(0, 10) : null,
    city: data.cli_dir_ciudad ?? null,
    address: data.cli_dir_detalle ?? null,
    maritalStatus: maritalStatusFromEquisuiza(data.cli_est_civil),
    gender: genderFromEquisuiza(data.cli_genero),
  };
}
