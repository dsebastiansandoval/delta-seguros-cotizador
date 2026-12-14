import { describe, expect, it } from "vitest";
import { checkEquisuizaEligibility } from "./equisuiza-eligibility";
import type { EquisuizaQuoteRequest } from "./equisuiza.types";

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

describe("checkEquisuizaEligibility", () => {
  it("un vehículo dentro de todas las reglas es elegible", () => {
    expect(checkEquisuizaEligibility(baseRequest(), 2026)).toEqual({ eligible: true });
  });

  it("rechaza persona jurídica", () => {
    const result = checkEquisuizaEligibility(
      baseRequest({ client: { ...baseRequest().client, personType: "JURIDICA" } }),
      2026,
    );
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("empresa") });
  });

  it("rechaza RUC de empresa privada (tercer dígito 9) aunque personType venga NATURAL", () => {
    const result = checkEquisuizaEligibility(
      baseRequest({ client: { ...baseRequest().client, documentNumber: "1791234567001" } }),
      2026,
    );
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("empresa") });
  });

  it("rechaza RUC de entidad pública (tercer dígito 6)", () => {
    const result = checkEquisuizaEligibility(
      baseRequest({ client: { ...baseRequest().client, documentNumber: "1760001234001" } }),
      2026,
    );
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("empresa") });
  });

  it("acepta el RUC de persona natural (cédula + 001, tercer dígito 1)", () => {
    const result = checkEquisuizaEligibility(
      baseRequest({ client: { ...baseRequest().client, documentNumber: "1710034065001" } }),
      2026,
    );
    expect(result).toEqual({ eligible: true });
  });

  it("rechaza vehículo sobre USD 150.000", () => {
    const result = checkEquisuizaEligibility(
      baseRequest({ commercialValueCents: 150_001 * 100, insuredValueCents: 150_001 * 100 }),
      2026,
    );
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("150.000") });
  });

  it("rechaza vehículo de más de 12 años", () => {
    const result = checkEquisuizaEligibility(baseRequest({ vehicle: { ...baseRequest().vehicle, year: 2013 } }), 2026);
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("Antigüedad") });
  });

  it("acepta exactamente 12 años (límite inclusive)", () => {
    const result = checkEquisuizaEligibility(baseRequest({ vehicle: { ...baseRequest().vehicle, year: 2014 } }), 2026);
    expect(result).toEqual({ eligible: true });
  });

  it("rechaza suma asegurada por debajo del -15%", () => {
    const result = checkEquisuizaEligibility(baseRequest({ insuredValueCents: 1_600_000 }), 2026); // -20%
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("±15%") });
  });

  it("rechaza suma asegurada por encima del +15%", () => {
    const result = checkEquisuizaEligibility(baseRequest({ insuredValueCents: 2_500_000 }), 2026); // +25%
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("±15%") });
  });

  it("acepta suma asegurada justo en el límite de +15%", () => {
    const result = checkEquisuizaEligibility(baseRequest({ insuredValueCents: 2_300_000 }), 2026);
    expect(result).toEqual({ eligible: true });
  });

  it("rechaza extras sobre el 20% del valor del vehículo", () => {
    const result = checkEquisuizaEligibility(baseRequest({ extrasValueCents: 500_000 }), 2026); // 25%
    expect(result).toEqual({ eligible: false, reason: expect.stringContaining("extras") });
  });

  it("acepta extras justo en el límite del 20%", () => {
    const result = checkEquisuizaEligibility(baseRequest({ extrasValueCents: 400_000 }), 2026);
    expect(result).toEqual({ eligible: true });
  });
});
