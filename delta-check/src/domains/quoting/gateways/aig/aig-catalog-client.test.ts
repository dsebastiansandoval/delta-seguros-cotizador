import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { resolveAigVehicleCatalog } from "./aig-catalog-client";

/**
 * Cubre el emparejamiento de marca/modelo contra el catálogo real de AIG —
 * en particular el caso de "EQA 350 I AC 5P 4X4 TA EV" (texto de
 * Equisuiza/ANT) vs "EQA 350 AC 5P 4X4 TA EV" (catálogo real de AIG,
 * confirmado en vivo 2026-12-11): una "I" de más que el match exacto no
 * tolera, pero sí debe resolverse por el fallback de un solo carácter.
 */
function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

describe("resolveAigVehicleCatalog", () => {
  const originalEmpresa = env.AIG_EMPRESA;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env.AIG_EMPRESA = "AIGMETROPOLITANA";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    env.AIG_EMPRESA = originalEmpresa;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function queue(marcas: unknown, modelos: unknown) {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { marcas })).mockResolvedValueOnce(jsonResponse(200, { modelos }));
  }

  it("empareja por coincidencia exacta cuando el texto es idéntico", async () => {
    queue(
      [{ marCodigoCore: 15, marNombre: "MERCEDES BENZ" }],
      [{ modCodigoCore: 253, modNombre: "EQA 350 AC 5P 4X4 TA EV", modCodTipoVehiculo: 44, marCodigoCore: 15, clase: "JEEP EV" }],
    );
    const match = await resolveAigVehicleCatalog("token", "MERCEDES BENZ", "EQA 350 AC 5P 4X4 TA EV");
    expect(match).toEqual({
      status: "MATCHED",
      match: { marCodigoCore: 15, modCodigoCore: 253, modCodTipoVehiculo: 44, clase: "JEEP EV" },
    });
  });

  it("empareja aunque el texto traiga un token de una sola letra de más (caso real: 'I' de Equisuiza/ANT)", async () => {
    queue(
      [{ marCodigoCore: 15, marNombre: "MERCEDES BENZ" }],
      [{ modCodigoCore: 253, modNombre: "EQA 350 AC 5P 4X4 TA EV", modCodTipoVehiculo: 44, marCodigoCore: 15, clase: "JEEP EV" }],
    );
    const match = await resolveAigVehicleCatalog("token", "MERCEDES BENZ", "EQA 350 I AC 5P 4X4 TA EV");
    expect(match).toEqual({
      status: "MATCHED",
      match: { marCodigoCore: 15, modCodigoCore: 253, modCodTipoVehiculo: 44, clase: "JEEP EV" },
    });
  });

  it("NO empareja si la diferencia es un token de 2+ caracteres (sería un trim real, ej. CROSS)", async () => {
    queue(
      [{ marCodigoCore: 2, marNombre: "TOYOTA" }],
      [{ modCodigoCore: 9, modNombre: "COROLLA", modCodTipoVehiculo: 5, marCodigoCore: 2, clase: "A" }],
    );
    const match = await resolveAigVehicleCatalog("token", "TOYOTA", "COROLLA CROSS");
    expect(match).toEqual({ status: "NOT_FOUND" });
  });

  it("devuelve NOT_FOUND si la marca no existe en el catálogo", async () => {
    queue([{ marCodigoCore: 2, marNombre: "TOYOTA" }], []);
    const match = await resolveAigVehicleCatalog("token", "MARCA INEXISTENTE", "MODELO X");
    expect(match).toEqual({ status: "NOT_FOUND" });
  });

  it("empareja ignorando el token de transmisión cuando el catálogo solo tiene una variante (caso real: Stepway Intens Fase II solo existe en TA)", async () => {
    queue(
      [{ marCodigoCore: 19, marNombre: "RENAULT" }],
      [{ modCodigoCore: 92, modNombre: "STEPWAY INTENS FASE II AC 16 5P 4X2 TA", modCodTipoVehiculo: 1, marCodigoCore: 19, clase: "SEDAN" }],
    );
    const match = await resolveAigVehicleCatalog("token", "RENAULT", "STEPWAY INTENS FASE II AC 1.6 5P 4X2 TM");
    expect(match).toEqual({
      status: "MATCHED",
      match: { marCodigoCore: 19, modCodigoCore: 92, modCodTipoVehiculo: 1, clase: "SEDAN" },
    });
  });

  /**
   * Plan B (2026-12-26): el caso Stepway Intens Fase II seguía fallando en
   * vivo porque el catálogo real de AIG terminó trayendo AMBAS variantes
   * (TM y TA) para ese trim — en vez de devolver "no reconoce" sin más,
   * ahora se devuelven los 2 candidatos para que el agente elija (ver
   * useAigVehicleLookup.ts).
   */
  it("devuelve AMBIGUOUS con los candidatos cuando el catálogo tiene ambas variantes por separado", async () => {
    queue(
      [{ marCodigoCore: 19, marNombre: "RENAULT" }],
      [
        { modCodigoCore: 72, modNombre: "SANDERO DYNAMIQUE AC 16 4P 4X2 TA", modCodTipoVehiculo: 1, marCodigoCore: 19, clase: "SEDAN" },
        { modCodigoCore: 100, modNombre: "SANDERO DYNAMIQUE AC 16 4P 4X2 TM", modCodTipoVehiculo: 1, marCodigoCore: 19, clase: "SEDAN" },
      ],
    );
    const match = await resolveAigVehicleCatalog("token", "RENAULT", "SANDERO DYNAMIQUE AC 1.6 4P 4X2 CVT");
    expect(match).toEqual({
      status: "AMBIGUOUS",
      candidates: [
        { label: "SANDERO DYNAMIQUE AC 16 4P 4X2 TA", match: { marCodigoCore: 19, modCodigoCore: 72, modCodTipoVehiculo: 1, clase: "SEDAN" } },
        { label: "SANDERO DYNAMIQUE AC 16 4P 4X2 TM", match: { marCodigoCore: 19, modCodigoCore: 100, modCodTipoVehiculo: 1, clase: "SEDAN" } },
      ],
    });
  });
});
