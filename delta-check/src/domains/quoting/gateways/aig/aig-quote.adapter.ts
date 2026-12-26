import { env } from "@/lib/env";
import { checkAigEligibility } from "./aig-eligibility";
import { resolveAigVehicleCatalog } from "./aig-catalog-client";
import { callAig, generateAigToken } from "./aig-http";
import { buildPlanesAutoRequest, buildPlanesKmRequest } from "./aig-request-builder";
import type { AigKmPlan, AigPlan, AigPlanesAutoResponse, AigPlanesKmResponse, AigQuoteRequest, AigQuoteResult } from "./aig.types";

function parsePlanesAutoResponse(raw: unknown): AigPlan[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Partial<AigPlanesAutoResponse>;
  if (!obj.transaccion || !Array.isArray(obj.planes)) return null;
  return obj.planes;
}

function parsePlanesKmResponse(raw: unknown): AigKmPlan[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Partial<AigPlanesKmResponse>;
  if (!obj.transaccion || !Array.isArray(obj.arrayPlanes)) return null;
  return obj.arrayPlanes;
}

/**
 * Orquesta "Obtener Planes" de AIG para los dos productos de solo-auto
 * (iGAuto y Kilómetros Paquete): token → homologar marca/modelo contra el
 * catálogo real de AIG → pedir planes de ambos productos en paralelo.
 *
 * A diferencia de Equisuiza, acá nunca hay que "crear un carrito" para
 * obtener el precio — "Obtener Planes" ya devuelve la prima completa. No
 * crea cotización ni emite (fuera de alcance de esta fase, confirmado con
 * David: por ahora solo cotizar/comparar precio).
 *
 * Nunca lanza — cualquier corte (no configurado, no elegible, error de red,
 * sin match de catálogo) vuelve como un `status` distinto de "QUOTED". Si
 * un producto falla pero el otro no, igual vuelve "QUOTED" con ese producto
 * en `null` — no todo o nada, cada aseguradora/producto es independiente.
 */
export class AigQuoteAdapter {
  async quote(input: AigQuoteRequest): Promise<AigQuoteResult> {
    if (!env.AIG_CORREO_USUARIO) return { status: "NOT_CONFIGURED" };

    const eligibility = checkAigEligibility(input);
    if (!eligibility.eligible) return { status: "INELIGIBLE", reason: eligibility.reason };

    const tokenResult = await generateAigToken();
    if (!tokenResult.ok) return { status: "ERROR", step: "token", message: tokenResult.message };
    const { token } = tokenResult;

    let vehicleMatch = input.vehicle.cachedCatalogMatch ?? null;
    let ambiguousLabels: string[] | undefined;
    if (!vehicleMatch) {
      const resolution = await resolveAigVehicleCatalog(token, input.vehicle.brand, input.vehicle.model);
      if (resolution.status === "MATCHED") vehicleMatch = resolution.match;
      else if (resolution.status === "AMBIGUOUS") ambiguousLabels = resolution.candidates.map((c) => c.label);
    }
    if (!vehicleMatch) {
      return {
        status: "ERROR",
        step: "catalog",
        message: ambiguousLabels
          ? `AIG tiene ${ambiguousLabels.length} coincidencias posibles para "${input.vehicle.brand} ${input.vehicle.model}" (${ambiguousLabels.join(" / ")}) — confirma cuál aplica en Marca/Modelo`
          : `AIG no reconoce la marca/modelo "${input.vehicle.brand} ${input.vehicle.model}" en su catálogo`,
      };
    }

    const correoUsuario = env.AIG_CORREO_USUARIO;
    const [autoResult, kmResult] = await Promise.all([
      callAig("ws-broker/planes-aig-auto", {
        method: "POST",
        token,
        body: buildPlanesAutoRequest(input, correoUsuario, vehicleMatch),
      }),
      callAig("ws-broker/planes-km", {
        method: "POST",
        token,
        body: buildPlanesKmRequest(input, correoUsuario, vehicleMatch),
      }),
    ]);

    const igAuto = autoResult.ok ? parsePlanesAutoResponse(autoResult.data) : null;
    const km = kmResult.ok ? parsePlanesKmResponse(kmResult.data) : null;

    if (!igAuto && !km) {
      return {
        status: "ERROR",
        step: "planes",
        message: !autoResult.ok ? autoResult.message : !kmResult.ok ? kmResult.message : "Respuesta de planes con formato inesperado",
      };
    }

    return {
      status: "QUOTED",
      igAuto,
      km,
      raw: {
        igAuto: autoResult.ok ? autoResult.data : { error: autoResult.message },
        km: kmResult.ok ? kmResult.data : { error: kmResult.message },
        vehicleMatch,
      },
    };
  }
}
