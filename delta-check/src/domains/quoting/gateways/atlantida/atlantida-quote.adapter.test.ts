import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { AtlantidaQuoteAdapter } from "./atlantida-quote.adapter";
import { buildAutoQuoteRequest, planTypeFor } from "./atlantida-request-builder";
import type { AtlantidaQuoteRequest } from "./atlantida.types";

/**
 * Integración (HTTP mockeado) contra las 2 llamadas de Atlántida —
 * /oauth2/token y /general-services-hdi/autoQuoteLT. La respuesta de
 * ejemplo (plan BASICO) sale tal cual del PDF "ATLANTIDASG - API RESTful -
 * WSCotización - IDDV4.0.pdf", sección 4.2.4.
 */

function baseRequest(overrides: Partial<AtlantidaQuoteRequest> = {}): AtlantidaQuoteRequest {
  return {
    client: { documentType: "CEDULA", documentNumber: "1711016467", personType: "NATURAL" },
    vehicle: { plate: "PCU7996" },
    insuredValueCents: 5_500_000,
    coverageType: "TODO_RIESGO",
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

const TOKEN_OK = jsonResponse(200, { access_token: "fake-access-token", expires_in: 3600, token_type: "Bearer" });

// Respuesta de ejemplo del PDF (plan BASICO) — se reusa con planType "FULL"
// para probar el camino feliz de "Todo riesgo", ya que el PDF no trae un
// ejemplo de respuesta FULL real.
const BASICO_PLAN = {
  planType: "BASICO",
  data: [
    { name: "Coverage_premium_total_damage", value: "503.4737967751277", type: "NUMERIC" },
    { name: "Coverage_premium_total_theft", value: "202.05621917153417", type: "NUMERIC" },
    { name: "Coverage_premium_accidental_death", value: "2.85", type: "NUMERIC" },
    { name: "Coverage_premium_third_party_civil_liability_injuries", value: "118.51332336009852", type: "NUMERIC" },
    { name: "Coverage_premium_third_party_civil_liability_damages", value: "100.22666069323947", type: "NUMERIC" },
    { name: "Patrimonial_Protection", value: "0", type: "NUMERIC" },
    { name: "Net_premium_with_commercial_discount", value: "934.27", type: "NUMERIC" },
    { name: "Superintendence_banks_insurance_contribution", value: "32.7", type: "NUMERIC" },
    { name: "Farmer_social_security_contribution", value: "4.67", type: "NUMERIC" },
    { name: "Issue_rights", value: "3", type: "NUMERIC" },
    { name: "Tax_base", value: "146.2", type: "NUMERIC" },
    { name: "Aggregated_value_tax", value: "934.27", type: "NUMERIC" },
    { name: "Total_premium", value: "1120.84", type: "NUMERIC" },
  ],
};
const AUTOQUOTE_OK = jsonResponse(200, [{ ...BASICO_PLAN, planType: "FULL" }]);

describe("AtlantidaQuoteAdapter", () => {
  const original = {
    clientId: env.ATLANTIDA_CLIENT_ID,
    clientSecret: env.ATLANTIDA_CLIENT_SECRET,
    brokerRuc: env.ATLANTIDA_BROKER_RUC,
    brokerBranch: env.ATLANTIDA_BROKER_BRANCH,
  };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.ATLANTIDA_CLIENT_ID = "test-client-id";
    env.ATLANTIDA_CLIENT_SECRET = "test-client-secret";
    env.ATLANTIDA_BROKER_RUC = "1792974909001";
    env.ATLANTIDA_BROKER_BRANCH = "PICHINCHA-QUITO";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    env.ATLANTIDA_CLIENT_ID = original.clientId;
    env.ATLANTIDA_CLIENT_SECRET = original.clientSecret;
    env.ATLANTIDA_BROKER_RUC = original.brokerRuc;
    env.ATLANTIDA_BROKER_BRANCH = original.brokerBranch;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function queue(...responses: Response[]) {
    for (const r of responses) fetchMock.mockImplementationOnce(() => Promise.resolve(r));
  }

  it("devuelve NOT_CONFIGURED sin llamar a nada si faltan credenciales o datos de bróker", async () => {
    env.ATLANTIDA_CLIENT_SECRET = undefined;
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toEqual({ status: "NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devuelve INELIGIBLE sin llamar a nada para RUC, pasaporte o placa inválida", async () => {
    const adapter = new AtlantidaQuoteAdapter();
    const ruc = await adapter.quote(baseRequest({ client: { documentType: "RUC", documentNumber: "1790012345001", personType: "JURIDICA" } }));
    const passport = await adapter.quote(baseRequest({ client: { documentType: "PASAPORTE", documentNumber: "A1234567", personType: "NATURAL" } }));
    const badPlate = await adapter.quote(baseRequest({ vehicle: { plate: "AB" } }));
    for (const r of [ruc, passport, badPlate]) expect(r).toMatchObject({ status: "INELIGIBLE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("camino feliz: /oauth2/token y luego autoQuoteLT con el access_token como Bearer", async () => {
    queue(TOKEN_OK, AUTOQUOTE_OK);
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED", netPremiumCents: 93_427, planType: "FULL" });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0]!;
    expect(String(tokenUrl)).toMatch(/\/oauth2\/token$/);
    expect(tokenInit.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const tokenBody = new URLSearchParams(tokenInit.body);
    expect(tokenBody.get("client_id")).toBe("test-client-id");
    expect(tokenBody.get("client_secret")).toBe("test-client-secret");
    expect(tokenBody.get("grant_type")).toBe("client_credentials");

    const [quoteUrl, quoteInit] = fetchMock.mock.calls[1]!;
    expect(String(quoteUrl)).toMatch(/\/autoQuoteLT$/);
    expect(quoteInit.headers.Authorization).toBe("Bearer fake-access-token");
    const body = JSON.parse(quoteInit.body);
    expect(body).toMatchObject({
      customerIdentificationType: "C",
      customerIdentificationNumber: "1711016467",
      vehiclePlateNumber: "PCU7996",
      brokerRuc: "1792974909001",
      brokerBranch: "PICHINCHA-QUITO",
      brokerPlanType: ["FULL"],
      vehicleIdentificationType: "PLACA",
    });
  });

  it("pide BASICO para Solo pérdida total", async () => {
    queue(TOKEN_OK, jsonResponse(200, [BASICO_PLAN]));
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest({ coverageType: "SOLO_PERDIDA_TOTAL" }));
    expect(result).toMatchObject({ status: "QUOTED", netPremiumCents: 93_427, planType: "BASICO" });
    const [, quoteInit] = fetchMock.mock.calls[1]!;
    expect(JSON.parse(quoteInit.body).brokerPlanType).toEqual(["BASICO"]);
  });

  it("error en token si la respuesta no trae un access_token reconocible", async () => {
    queue(jsonResponse(200, { token: "x" }));
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "token" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("error en token ante 401", async () => {
    queue(jsonResponse(401, { message: "Unauthorized" }));
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "token" });
  });

  it("array vacío → ERROR, sin lanzar", async () => {
    queue(TOKEN_OK, jsonResponse(200, []));
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "autoQuote" });
  });

  it("formato inesperado → ERROR, sin lanzar", async () => {
    queue(TOKEN_OK, jsonResponse(200, "<html>Bad gateway</html>"));
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "autoQuote" });
  });

  it("falta Net_premium_with_commercial_discount → ERROR", async () => {
    const planSinNeta = { planType: "FULL", data: BASICO_PLAN.data.filter((d) => d.name !== "Net_premium_with_commercial_discount") };
    queue(TOKEN_OK, jsonResponse(200, [planSinNeta]));
    const result = await new AtlantidaQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "autoQuote" });
    if (result.status === "ERROR") expect(result.message).toContain("Net_premium_with_commercial_discount");
  });
});

describe("atlantida-request-builder", () => {
  it("planTypeFor: FULL para Todo riesgo, BASICO para Solo pérdida total", () => {
    expect(planTypeFor("TODO_RIESGO")).toBe("FULL");
    expect(planTypeFor("SOLO_PERDIDA_TOTAL")).toBe("BASICO");
  });

  it("arma el cuerpo con placa normalizada y valor en dólares", () => {
    env.ATLANTIDA_BROKER_RUC = "1792974909001";
    env.ATLANTIDA_BROKER_BRANCH = "PICHINCHA-QUITO";
    const body = buildAutoQuoteRequest(baseRequest({ vehicle: { plate: "pcu-7996" } }));
    expect(body.vehiclePlateNumber).toBe("PCU7996");
    expect(body.brokerReferentialInsuredPrice).toBe(55000);
    expect(body.vehicleIdentificationType).toBe("PLACA");
    expect(body.brokerPlanTypeWithPatrimonialProtection).toBe(false);
  });
});
