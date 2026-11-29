import { describe, expect, it } from "vitest";
import { checkAigEligibility } from "./aig-eligibility";
import type { AigQuoteRequest } from "./aig.types";

function baseRequest(overrides: Partial<AigQuoteRequest> = {}): AigQuoteRequest {
  return {
    client: {
      documentType: "CEDULA",
      documentNumber: "1710034065",
      fullName: "JUAN PEREZ",
      gender: "MASCULINO",
      maritalStatus: "SOLTERO",
      birthDate: "1990-01-01",
    },
    vehicle: {
      plate: "PBX1234",
      brand: "TOYOTA",
      model: "YARIS",
      year: 2020,
      vehicleType: "SEDAN",
      fuelType: "GASOLINA",
      color: "BLANCO",
      province: "Pichincha",
    },
    insuredValueCents: 2_000_000, // $20,000
    extrasValueCents: 0,
    ...overrides,
  };
}

describe("checkAigEligibility", () => {
  it("un vehículo dentro de todas las reglas es elegible", () => {
    expect(checkAigEligibility(baseRequest())).toEqual({ eligible: true });
  });

  it("rechaza persona jurídica (RUC)", () => {
    const result = checkAigEligibility(
      baseRequest({ client: { ...baseRequest().client, documentType: "RUC" } }),
    );
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("jurídicas") });
  });

  it("rechaza valor asegurado por debajo del mínimo (USD 5.000)", () => {
    const result = checkAigEligibility(baseRequest({ insuredValueCents: 499_900 }));
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("mínimo") });
  });

  it("acepta exactamente el mínimo (USD 5.000)", () => {
    const result = checkAigEligibility(baseRequest({ insuredValueCents: 500_000 }));
    expect(result).toEqual({ eligible: true });
  });

  it("rechaza valor asegurado por encima del máximo (USD 100.000)", () => {
    const result = checkAigEligibility(baseRequest({ insuredValueCents: 10_000_100 }));
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("máximo") });
  });

  it("acepta exactamente el máximo (USD 100.000)", () => {
    const result = checkAigEligibility(baseRequest({ insuredValueCents: 10_000_000 }));
    expect(result).toEqual({ eligible: true });
  });
});
