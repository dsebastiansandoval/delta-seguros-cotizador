import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { AigQuoteAdapter } from "./aig-quote.adapter";
import type { AigQuoteRequest } from "./aig.types";

/**
 * Integración (HTTP mockeado) contra la cadena de AIG: token → catálogo
 * (marca/modelo) → planes (iGAuto + Km, en paralelo). A diferencia de
 * Equisuiza no hay pasos de cumplimiento/antifraude — por eso el único
 * caso de "salteo" relevante es el catálogo ya cacheado (ver
 * useAigVehicleLookup.ts / vehicles.aig*).
 */

function baseRequest(overrides: Partial<AigQuoteRequest> = {}): AigQuoteRequest {
  return {
    client: {
      documentType: "CEDULA",
      documentNumber: "1710034065",
      fullName: "Juan Pérez",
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
      color: "ROJO",
      province: "PICHINCHA",
    },
    insuredValueCents: 2_000_000, // $20,000 — dentro de los límites de AIG (5,000-100,000)
    extrasValueCents: 0,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

const TOKEN_OK = jsonResponse(200, { error: false, token: "fake-token" });
const MARCAS_OK = jsonResponse(200, { marcas: [{ marCodigoCore: 1, marNombre: "TOYOTA" }] });
const MODELOS_OK = jsonResponse(200, { modelos: [{ modCodigoCore: 2, modNombre: "YARIS", modCodTipoVehiculo: 5, marCodigoCore: 1, clase: "A" }] });
const PLANES_AUTO_OK = jsonResponse(200, { transaccion: true, planes: [] });
const PLANES_KM_OK = jsonResponse(200, { transaccion: true, arrayPlanes: [] });

describe("AigQuoteAdapter", () => {
  const originalCorreo = env.AIG_CORREO_USUARIO;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.AIG_CORREO_USUARIO = "test@example.com";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    env.AIG_CORREO_USUARIO = originalCorreo;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function queue(...responses: Response[]) {
    for (const r of responses) fetchMock.mockImplementationOnce(() => Promise.resolve(r));
  }

  it("devuelve NOT_CONFIGURED sin llamar a nada si no hay correo de usuario", async () => {
    env.AIG_CORREO_USUARIO = undefined;
    const result = await new AigQuoteAdapter().quote(baseRequest());
    expect(result).toEqual({ status: "NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devuelve INELIGIBLE sin llamar a nada si no pasa las reglas de negocio (RUC)", async () => {
    const result = await new AigQuoteAdapter().quote(baseRequest({ client: { ...baseRequest().client, documentType: "RUC" } }));
    expect(result).toMatchObject({ status: "INELIGIBLE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("camino feliz: token → catálogo → planes (5 llamadas)", async () => {
    queue(TOKEN_OK, MARCAS_OK, MODELOS_OK, PLANES_AUTO_OK, PLANES_KM_OK);
    const result = await new AigQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "QUOTED" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("con el catálogo ya cacheado, se salta la homologación marca/modelo (3 llamadas, no 5)", async () => {
    queue(TOKEN_OK, PLANES_AUTO_OK, PLANES_KM_OK);
    const result = await new AigQuoteAdapter().quote(
      baseRequest({
        vehicle: {
          ...baseRequest().vehicle,
          cachedCatalogMatch: { marCodigoCore: 1, modCodigoCore: 2, modCodTipoVehiculo: 5, clase: "A" },
        },
      }),
    );
    expect(result).toMatchObject({ status: "QUOTED" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reporta ERROR de catálogo si no hay match de marca/modelo (sin caché)", async () => {
    queue(TOKEN_OK, jsonResponse(200, { marcas: [] }));
    const result = await new AigQuoteAdapter().quote(baseRequest());
    expect(result).toMatchObject({ status: "ERROR", step: "catalog" });
  });

  it("reporta ERROR de catálogo con los candidatos en el mensaje cuando hay ambigüedad (TM/TA)", async () => {
    queue(
      TOKEN_OK,
      jsonResponse(200, { marcas: [{ marCodigoCore: 19, marNombre: "RENAULT" }] }),
      jsonResponse(200, {
        modelos: [
          { modCodigoCore: 72, modNombre: "SANDERO DYNAMIQUE AC 16 4P 4X2 TA", modCodTipoVehiculo: 1, marCodigoCore: 19, clase: "SEDAN" },
          { modCodigoCore: 100, modNombre: "SANDERO DYNAMIQUE AC 16 4P 4X2 TM", modCodTipoVehiculo: 1, marCodigoCore: 19, clase: "SEDAN" },
        ],
      }),
    );
    const result = await new AigQuoteAdapter().quote(
      baseRequest({ vehicle: { ...baseRequest().vehicle, brand: "RENAULT", model: "SANDERO DYNAMIQUE AC 1.6 4P 4X2 CVT" } }),
    );
    expect(result).toMatchObject({ status: "ERROR", step: "catalog" });
    if (result.status === "ERROR") {
      expect(result.message).toContain("SANDERO DYNAMIQUE AC 16 4P 4X2 TA");
      expect(result.message).toContain("SANDERO DYNAMIQUE AC 16 4P 4X2 TM");
    }
  });
});
