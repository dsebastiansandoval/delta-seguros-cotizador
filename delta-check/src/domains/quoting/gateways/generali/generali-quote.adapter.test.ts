import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { GeneraliQuoteAdapter } from "./generali-quote.adapter";
import { extractIdToken } from "./generali-http";
import { buildTarificadorRequest, claseFor, placaFor, zonaFor } from "./generali-request-builder";
import type { GeneraliQuoteRequest } from "./generali.types";

/**
 * Integración (HTTP mockeado) contra las 2 llamadas de Generali — /auth y
 * /api/v1/tarificador. La forma de las respuestas sale de la plantilla del
 * PDF (sin respuesta real todavía), así que estos tests fijan también el
 * comportamiento "no adivinar" ante respuestas ambiguas.
 */

// JWT de forma válida (3 segmentos), contenido irrelevante.
const FAKE_ID_TOKEN = "aaa.bbb.ccc";

function baseRequest(overrides: Partial<GeneraliQuoteRequest> = {}): GeneraliQuoteRequest {
  return {
    client: { documentType: "CEDULA", documentNumber: "1710034065", personType: "NATURAL" },
    vehicle: {
      plate: "PBX-1234",
      brand: "Mazda",
      model: "Mazda 2 SDN AC 1.5",
      year: 2026,
      vehicleType: "SEDAN",
      bodyType: "LIVIANO",
      color: "Blanco",
      province: "Pichincha",
    },
    insuredValueCents: 2_099_900,
    coverageType: "TODO_RIESGO",
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

const AUTH_OK = jsonResponse(200, { idToken: FAKE_ID_TOKEN });
const RESULT_ROW = {
  placa: "PBX1234",
  tasa: 3.1,
  prima: 650.97,
  tipo: "TODO RIESGO",
  valorAsegurado: 20999,
  nombreAsegurado: "JUAN PEREZ",
  marca: "MAZDA",
  modelo: "MAZDA 2",
  anioModelo: 2026,
};
const TARIFICADOR_OK = jsonResponse(200, { data: { message: "Ok", cotizacion: null, result: [RESULT_ROW] } });

describe("GeneraliQuoteAdapter", () => {
  const original = { email: env.GENERALI_EMAIL, password: env.GENERALI_PASSWORD, broker: env.GENERALI_BROKER_CODE };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.GENERALI_EMAIL = "test@example.com";
    env.GENERALI_PASSWORD = "test-password";
    env.GENERALI_BROKER_CODE = "999";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    env.GENERALI_EMAIL = original.email;
    env.GENERALI_PASSWORD = original.password;
    env.GENERALI_BROKER_CODE = original.broker;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function queue(...responses: Response[]) {
    for (const r of responses) fetchMock.mockImplementationOnce(() => Promise.resolve(r));
  }

  it("devuelve NOT_CONFIGURED sin llamar a nada si falta el código de bróker", async () => {
    env.GENERALI_BROKER_CODE = undefined;
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toEqual({ status: "NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devuelve INELIGIBLE sin llamar a nada para RUC, pasaporte o Solo pérdida total", async () => {
    const adapter = new GeneraliQuoteAdapter();
    const ruc = await adapter.quote(baseRequest({ client: { documentType: "RUC", documentNumber: "1790012345001", personType: "JURIDICA" } }));
    const passport = await adapter.quote(baseRequest({ client: { documentType: "PASAPORTE", documentNumber: "A1234567", personType: "NATURAL" } }));
    const ptotal = await adapter.quote(baseRequest({ coverageType: "SOLO_PERDIDA_TOTAL" }));
    for (const r of [ruc, passport, ptotal]) expect(r).toMatchObject({ status: "INELIGIBLE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("camino feliz: /auth y luego el tarificador con el idToken como Bearer", async () => {
    queue(AUTH_OK, TARIFICADOR_OK);
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED", netPremiumCents: 65_097, ratePercent: 3.1, tipo: "TODO RIESGO" });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [authUrl, authInit] = fetchMock.mock.calls[0]!;
    expect(String(authUrl)).toMatch(/\/auth$/);
    expect(JSON.parse(authInit.body)).toEqual({ email: "test@example.com", password: "test-password" });

    const [tarUrl, tarInit] = fetchMock.mock.calls[1]!;
    expect(String(tarUrl)).toMatch(/\/api\/v1\/tarificador$/);
    expect(tarInit.headers.Authorization).toBe(`Bearer ${FAKE_ID_TOKEN}`);
    const body = JSON.parse(tarInit.body);
    expect(body.datosPoliza).toEqual({ zona: "Q", producto: "89", usuario: "", grabaCotizacion: "false" });
    expect(body.datosBroker).toEqual({ codigo: "999" });
  });

  it("acepta el idToken dentro de AuthenticationResult (forma de Cognito)", async () => {
    queue(jsonResponse(200, { AuthenticationResult: { IdToken: FAKE_ID_TOKEN } }), TARIFICADOR_OK);
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED" });
  });

  it("error en auth si la respuesta no trae un idToken reconocible", async () => {
    queue(jsonResponse(200, { accessToken: "x" }));
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "auth" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("error en auth ante 401", async () => {
    queue(jsonResponse(401, { message: "Unauthorized" }));
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "auth" });
  });

  it("no adivina: varios resultados sin uno reconocible como Todo riesgo → ERROR con los tipos", async () => {
    queue(
      AUTH_OK,
      jsonResponse(200, {
        data: { message: "Ok", cotizacion: null, result: [{ ...RESULT_ROW, tipo: "PLAN A" }, { ...RESULT_ROW, tipo: "PLAN B", prima: 400 }] },
      }),
    );
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "tarificador" });
    if (result.status === "ERROR") expect(result.message).toContain("PLAN A, PLAN B");
  });

  it("con varios resultados, elige el de Todo riesgo", async () => {
    queue(
      AUTH_OK,
      jsonResponse(200, {
        data: { message: "Ok", cotizacion: null, result: [{ ...RESULT_ROW, tipo: "PERDIDA TOTAL", prima: 300 }, RESULT_ROW] },
      }),
    );
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED", netPremiumCents: 65_097 });
  });

  it("resultado vacío → ERROR con el mensaje de Generali", async () => {
    queue(AUTH_OK, jsonResponse(200, { data: { message: "Vehiculo no asegurable", cotizacion: null, result: [] } }));
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "tarificador" });
    if (result.status === "ERROR") expect(result.message).toContain("Vehiculo no asegurable");
  });

  it("formato inesperado → ERROR, sin lanzar", async () => {
    queue(AUTH_OK, jsonResponse(200, "<html>Bad gateway</html>"));
    const result = await new GeneraliQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "tarificador" });
  });
});

describe("generali-request-builder", () => {
  it("mapea carrocería a clase de Generali", () => {
    expect(claseFor(baseRequest().vehicle)).toBe("002");
    expect(claseFor({ ...baseRequest().vehicle, vehicleType: "PICKUP" })).toBe("003");
    expect(claseFor({ ...baseRequest().vehicle, vehicleType: "JEEP" })).toBe("015");
    expect(claseFor({ ...baseRequest().vehicle, vehicleType: null, bodyType: "PICKUP" })).toBe("003");
  });

  it("mapea provincia a zona Q/G/V", () => {
    expect(zonaFor("Guayas")).toBe("G");
    expect(zonaFor("Azuay")).toBe("V");
    expect(zonaFor("Pichincha")).toBe("Q");
    expect(zonaFor(null)).toBe("Q");
  });

  it("normaliza la placa y usa S/P cuando no hay", () => {
    expect(placaFor("pbx-1234")).toBe("PBX1234");
    expect(placaFor("")).toBe("S/P");
    expect(placaFor("S/P")).toBe("S/P");
  });

  it("arma el cuerpo con valor en dólares, marca/modelo en mayúsculas y grabaCotizacion false", () => {
    const body = buildTarificadorRequest(baseRequest());
    expect(body.datosVehiculo).toEqual({
      placa: "PBX1234",
      valor: 20999,
      des_marca: "MAZDA",
      des_modelo: "MAZDA 2 SDN AC 1.5",
      anio: 2026,
      color: "BLANCO",
      clase: "002",
    });
    expect(body.datosAsegurado).toEqual({ identificacionTipo: "C", identificacion: "1710034065" });
    expect(body.datosPoliza.grabaCotizacion).toBe("false");
  });

  it("extractIdToken ignora valores que no tienen forma de JWT", () => {
    expect(extractIdToken({ idToken: "no-es-jwt" })).toBeNull();
    expect(extractIdToken({ data: { idToken: FAKE_ID_TOKEN } })).toBe(FAKE_ID_TOKEN);
  });
});
