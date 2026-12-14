import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { EquisuizaQuoteAdapter, lookupEquisuizaVehicleCatalog } from "./equisuiza-quote.adapter";
import type { EquisuizaQuoteRequest } from "./equisuiza.types";

/**
 * Integración (HTTP mockeado) contra la cadena completa de 7 llamadas —
 * ver equisuiza-quote.adapter.ts. Cubre: camino feliz, cada corte temprano
 * (no elegible, lista negra, semáforo, formato inesperado) y el
 * comportamiento "falla cerrado" ante respuestas ambiguas, que es la parte
 * sensible en términos de seguridad/cumplimiento de esta integración.
 */

function baseRequest(overrides: Partial<EquisuizaQuoteRequest> = {}): EquisuizaQuoteRequest {
  return {
    client: {
      documentNumber: "1710034065",
      personType: "NATURAL",
      firstName: "Juan",
      lastName: "Pérez",
      businessName: null,
      gender: "MASCULINO",
      maritalStatus: "SOLTERO",
      birthDate: "1990-01-01",
      email: "juan@example.com",
      phone: "0999999999",
      city: "QUITO",
      address: "Av. Siempre Viva 123",
    },
    vehicle: {
      plate: "PBX1234",
      brand: "TOYOTA",
      model: "YARIS",
      year: 2020,
      vehicleType: "SEDAN",
      chassis: null,
    },
    commercialValueCents: 2_000_000, // $20,000
    insuredValueCents: 2_000_000,
    extrasValueCents: 0,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function textResponse(status: number, body: string) {
  return { ok: status >= 200 && status < 300, status, text: async () => body } as Response;
}

const CLIENT_INFO_OK = jsonResponse(200, { data: { cli_cod_est_civil: 2, cli_est_civil: "CASADO" }, codigo: 200, mensaje: "Success" });
const CLIENT_INFO_UNKNOWN_CLIENT = jsonResponse(200, { data: null, codigo: 404, mensaje: "No encontrado" });
const BLACKLIST_CLEAR = jsonResponse(200, { error: 0, mensaje: "", respuesta: false });
const BLACKLIST_BLOCKED = jsonResponse(200, { error: 0, mensaje: "", respuesta: true });
const ACTIVE_POLICY_OK = jsonResponse(200, { data: [], codigo: 200, mensaje: "Success" });
const VEHICLE_INFO_OK = jsonResponse(200, {
  data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: "892", cod_submodelo: "229", cod_tipo: "77" },
  codigo: 200,
  mensaje: "Success",
});
const RISK_VERDE = jsonResponse(200, {
  puntaje: "100",
  codigoAlerta: "0",
  descripcion: "VERDE",
  indicador: null,
  logs: "",
  alertas: "",
  mensaje: "",
  codigo: 0,
});
const RATE_OK = jsonResponse(200, { Error: 0, Mensaje: null, Respuesta: "0.0393" });
const FINAL_PREMIUM_OK = jsonResponse(200, {
  Error: 0,
  Mensaje: null,
  Respuesta: JSON.stringify({ ResultCode: 0, ResultDescription: "", PrimaNeta: 982.5, PrimaTotal: 1100.0 }),
});

describe("EquisuizaQuoteAdapter", () => {
  const originalKey = env.EQUISUIZA_SUBSCRIPTION_KEY;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.EQUISUIZA_SUBSCRIPTION_KEY = "test-subscription-key";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    env.EQUISUIZA_SUBSCRIPTION_KEY = originalKey;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function queue(...responses: Array<Response | Promise<never>>) {
    for (const r of responses) fetchMock.mockImplementationOnce(() => (r instanceof Promise ? r : Promise.resolve(r)));
  }

  it("devuelve NOT_CONFIGURED sin llamar a nada si no hay subscription key", async () => {
    env.EQUISUIZA_SUBSCRIPTION_KEY = undefined;
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toEqual({ status: "NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devuelve INELIGIBLE sin llamar a ningún endpoint si no pasa las reglas de negocio", async () => {
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest({ client: { ...baseRequest().client, personType: "JURIDICA" } }));
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("camino feliz: cotiza y arma la prima a partir de las 7 llamadas", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED", netPremiumCents: 98_250, totalPremiumCents: 110_000, ratePercent: 0.0393 });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("con catálogo ya cacheado, se salta 'Información de Vehículo' pero SIEMPRE llama 'Información Cliente' (6 llamadas, no 7) — Listas Negras exige sus datos frescos", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    const result = await new EquisuizaQuoteAdapter().quote(
      baseRequest({
        client: { ...baseRequest().client, cachedCodEstadoCivil: 2 },
        vehicle: {
          ...baseRequest().vehicle,
          cachedCatalogCodes: { codMarca: "377", codModeloBase: "892", codTipo: "77" },
          cachedPrecioPromedioCents: 2_000_000,
        },
      }),
    );
    expect(result).toMatchObject({ status: "QUOTED" });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const rateCallBody = JSON.parse((fetchMock.mock.calls[4][1] as RequestInit).body as string);
    expect(rateCallBody).toMatchObject({ CodMarca: "377", CodModeloBase: "892", CodEstadoCivil: 2 });
  });

  it("usa el estado civil que Equisuiza resuelve para ese cliente, no un valor fijo", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    await new EquisuizaQuoteAdapter().quote(baseRequest());
    const rateCallBody = JSON.parse((fetchMock.mock.calls[5][1] as RequestInit).body as string);
    expect(rateCallBody.CodEstadoCivil).toBe(2);
  });

  it("cae al default sin confirmar si Equisuiza no conoce todavía al cliente", async () => {
    queue(CLIENT_INFO_UNKNOWN_CLIENT, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result.status).toBe("QUOTED");
    const rateCallBody = JSON.parse((fetchMock.mock.calls[5][1] as RequestInit).body as string);
    expect(rateCallBody.CodEstadoCivil).toBe(1);
  });

  it("bloquea por listas negras y no sigue llamando al resto de la cadena", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_BLOCKED);
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result.status).toBe("BLACKLISTED");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falla cerrado si la respuesta de listas negras no trae ningún campo reconocido (cumplimiento)", async () => {
    queue(CLIENT_INFO_OK, jsonResponse(200, { algo: "inesperado" }));
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "blacklist" });
    if (result.status === "ERROR") expect(result.message).toContain("no concluyente");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("corta en 'vehicleInfo' si Equisuiza no tiene catálogo completo para la placa (cod_modelo null)", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, { data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: null, cod_tipo: "77" }, codigo: 200, mensaje: "Success" }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "vehicleInfo" });
    if (result.status === "ERROR") expect(result.message).toContain("catálogo");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("bloquea vehículos pesados/motos (cod_tipo fuera de los 6 permitidos) antes de llamar Riesgo", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, {
        data: { placa: "GBP5308", marca: "HINO", modelo: "CAMION", cod_marca: "386", cod_modelo: "186", cod_tipo: "84" },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    if (result.status === "INELIGIBLE") expect(result.reason).toContain("pesado o moto");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("bloquea por tolerancia ±15% real contra preciopromedio, aunque pase el filtro previo de commercialValueCents", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, {
        data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: "892", cod_tipo: "77", preciopromedio: "10000.0000" },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    // baseRequest(): commercialValueCents = insuredValueCents = $20,000 — pasa
    // el chequeo pre-flight (contra sí mismo), pero preciopromedio real es
    // $10,000 (±15% = $8,500-$11,500) — debe bloquear igual.
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    if (result.status === "INELIGIBLE") expect(result.reason).toContain("precio promedio");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("descarta el caché si codTipo es null (vehículo prellenado antes de que esa columna existiera) y vuelve a llamar", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, {
        data: { placa: "PBX1234", marca: "FORD", modelo: "CAMION", cod_marca: "400", cod_modelo: "500", cod_tipo: "90" },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(
      baseRequest({
        vehicle: {
          ...baseRequest().vehicle,
          cachedCatalogCodes: { codMarca: "377", codModeloBase: "892", codTipo: null },
          cachedPrecioPromedioCents: 2_000_000,
        },
      }),
    );
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    if (result.status === "INELIGIBLE") expect(result.reason).toContain("pesado o moto");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("descarta el caché si falta cachedPrecioPromedioCents y vuelve a llamar — la tolerancia ±15% usa el preciopromedio fresco", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, {
        data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: "892", cod_tipo: "77", preciopromedio: "10000.0000" },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    // baseRequest(): insuredValueCents = $20,000 — el caché trae codTipo pero
    // NO cachedPrecioPromedioCents, así que se descarta entero y se vuelve a
    // llamar; el preciopromedio fresco ($10,000, ±15% = $8,500-$11,500) bloquea.
    const result = await new EquisuizaQuoteAdapter().quote(
      baseRequest({
        vehicle: { ...baseRequest().vehicle, cachedCatalogCodes: { codMarca: "377", codModeloBase: "892", codTipo: "77" } },
      }),
    );
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    if (result.status === "INELIGIBLE") expect(result.reason).toContain("precio promedio");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("falla cerrado (INELIGIBLE) si ni una respuesta fresca de Equisuiza trae cod_tipo", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, {
        data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: "892" },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    if (result.status === "INELIGIBLE") expect(result.reason).toContain("no se puede confirmar");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("acepta cod_tipo numérico (no solo string) y sigue el camino feliz", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      jsonResponse(200, {
        data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: "892", cod_tipo: 77 },
        codigo: 200,
        mensaje: "Success",
      }),
      RISK_VERDE,
      RATE_OK,
      FINAL_PREMIUM_OK,
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED" });
  });

  it("corta en 'vehicleInfo' si esa llamada falla por red incluso tras reintentar (ahora es obligatoria, no informativa)", async () => {
    const timeout = () => Promise.reject(Object.assign(new Error("fail"), { name: "AbortError" }));
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, timeout(), timeout());
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "vehicleInfo" });
    if (result.status === "ERROR") expect(result.message).toContain("no respondió a tiempo");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("reintenta una vez ante timeout y sigue si el segundo intento responde bien", async () => {
    const timeout = () => Promise.reject(Object.assign(new Error("fail"), { name: "AbortError" }));
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, timeout(), VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED" });
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("bloquea por semáforo de riesgo NARANJA/ROJO sin calcular tasa", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      VEHICLE_INFO_OK,
      jsonResponse(200, {
        puntaje: "10",
        codigoAlerta: "1",
        descripcion: "ROJO",
        indicador: null,
        logs: "",
        alertas: "",
        mensaje: "Proceso exitoso", // confirma que esto NUNCA se usa como mensaje — ver str_retorno abajo
        codigo: 0,
        str_retorno: "riesgo alto",
      }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "RISK_BLOCKED", semaphore: "ROJO", message: "riesgo alto" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("bloquea con BELOW_MINIMUM_PREMIUM si la prima total calculada queda por debajo de USD 400", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      VEHICLE_INFO_OK,
      RISK_VERDE,
      RATE_OK,
      jsonResponse(200, { Error: 0, Mensaje: null, Respuesta: JSON.stringify({ PrimaNeta: 300, PrimaTotal: 350 }) }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "BELOW_MINIMUM_PREMIUM", totalPremiumCents: 35_000 });
  });

  it("reporta ERROR de formato si la tasa comercial no trae ningún campo reconocido", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, jsonResponse(200, { campoDesconocido: 1 }));
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "rate" });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("reporta ERROR de formato si el JSON interno de 'Respuesta' en la prima final no parsea", async () => {
    queue(
      CLIENT_INFO_OK,
      BLACKLIST_CLEAR,
      ACTIVE_POLICY_OK,
      VEHICLE_INFO_OK,
      RISK_VERDE,
      RATE_OK,
      jsonResponse(200, { Error: 0, Mensaje: null, Respuesta: "{esto no es json" }),
    );
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "finalPremium" });
  });

  it("no revienta si Equisuiza responde texto no-JSON (ej. página de error de su API Manager)", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, textResponse(200, "<html>502 Bad Gateway</html>"));
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "rate" });
  });

  it("nunca incluye la subscription key en el trace guardado (raw)", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    const result = await new EquisuizaQuoteAdapter().quote(baseRequest());
    expect(JSON.stringify(result)).not.toContain(env.EQUISUIZA_SUBSCRIPTION_KEY as string);
  });

  it("envía la subscription key solo como header, nunca en la URL ni el body", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    await new EquisuizaQuoteAdapter().quote(baseRequest());
    for (const call of fetchMock.mock.calls) {
      const [url, options] = call as [URL, RequestInit];
      expect(url.toString()).not.toContain(env.EQUISUIZA_SUBSCRIPTION_KEY);
      expect(JSON.stringify(options.body ?? "")).not.toContain(env.EQUISUIZA_SUBSCRIPTION_KEY as string);
      expect((options.headers as Record<string, string>)["Ocp-Apim-Subscription-Key"]).toBe(env.EQUISUIZA_SUBSCRIPTION_KEY);
    }
  });

  it("codifica la placa de forma segura en la query string aunque traiga caracteres especiales", async () => {
    queue(CLIENT_INFO_OK, BLACKLIST_CLEAR, ACTIVE_POLICY_OK, VEHICLE_INFO_OK, RISK_VERDE, RATE_OK, FINAL_PREMIUM_OK);
    const maliciousPlate = "ABC123\r\nX-Injected: 1";
    await new EquisuizaQuoteAdapter().quote(baseRequest({ vehicle: { ...baseRequest().vehicle, plate: maliciousPlate } }));
    const activePolicyUrl = fetchMock.mock.calls[2][0] as URL;
    expect(activePolicyUrl.pathname.endsWith("/api/v1.1/gestionproductos/poliza/vehiculo/validarVigencia")).toBe(true);
    expect(activePolicyUrl.searchParams.get("placa")).toBe(maliciousPlate);
  });
});

/**
 * `lookupEquisuizaVehicleCatalog` — prellenado suelto de "Nueva cotización"
 * (ver useEquisuizaVehicleLookup.ts). Cubre que `color`/`anio`/
 * `preciopromedio`/`cod_tipo` (la respuesta real trae más campos de los que
 * solo marca/modelo/catálogo) se extraigan — `preciopromedio`, no
 * `precioventa`/`preciominimo`/`preciomaximo`/`valoravaluo`, es la
 * referencia real que usa el portal de Equisuiza para la tolerancia ±15%
 * (confirmado 2026-12-11 contra capturas reales, ver nota en equisuiza.types.ts).
 */
describe("lookupEquisuizaVehicleCatalog", () => {
  const originalKey = env.EQUISUIZA_SUBSCRIPTION_KEY;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.EQUISUIZA_SUBSCRIPTION_KEY = "test-subscription-key";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    env.EQUISUIZA_SUBSCRIPTION_KEY = originalKey;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("extrae color/año/valor comercial sugerido (precioventa) además del catálogo marca/modelo", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        data: {
          placa: "PDK9518",
          marca: "PEUGEOT",
          modelo: "301",
          cod_marca: "377",
          cod_modelo: "892",
          cod_tipo: "77",
          color: "PLOMO",
          anio: "2020",
          preciopromedio: "14551.0000",
        },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    const result = await lookupEquisuizaVehicleCatalog("PDK9518");
    expect(result).toEqual({
      status: "FOUND",
      marca: "PEUGEOT",
      modelo: "301",
      codMarca: "377",
      codModeloBase: "892",
      codTipo: "77",
      color: "PLOMO",
      year: 2020,
      // $14.551 → $14.500 — redondeado hacia abajo a la centena (ver roundDownToNearestHundredDollars).
      suggestedCommercialValueCents: 1_450_000,
      precioPromedioCents: 1_455_100,
    });
  });

  it("devuelve color/year/suggestedCommercialValueCents en null si no vienen en la respuesta", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        data: { placa: "PBX1234", marca: "TOYOTA", modelo: "YARIS", cod_marca: "377", cod_modelo: "892", cod_tipo: "77" },
        codigo: 200,
        mensaje: "Success",
      }),
    );
    const result = await lookupEquisuizaVehicleCatalog("PBX1234");
    expect(result).toEqual({
      status: "FOUND",
      marca: "TOYOTA",
      modelo: "YARIS",
      codMarca: "377",
      codModeloBase: "892",
      codTipo: "77",
      color: null,
      year: null,
      suggestedCommercialValueCents: null,
      precioPromedioCents: null,
    });
  });

  it("devuelve NOT_FOUND si la placa no está registrada en Equisuiza (codigo !== 200)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: null, codigo: 404, mensaje: "No encontrado" }));
    const result = await lookupEquisuizaVehicleCatalog("ZZZ9999");
    expect(result).toEqual({ status: "NOT_FOUND" });
  });

  it("devuelve NOT_CONFIGURED sin llamar a nada si no hay subscription key", async () => {
    env.EQUISUIZA_SUBSCRIPTION_KEY = undefined;
    const result = await lookupEquisuizaVehicleCatalog("PBX1234");
    expect(result).toEqual({ status: "NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
