import type { AigQuoteRequest } from "./aig.types";
import { AIG_INSURED_VALUE_LIMITS } from "./aig-identity";

/**
 * Reglas de elegibilidad de AIG para cotizar por API — confirmadas contra el
 * Manual de Usuario v1.1 y la respuesta real de `site/listar-colores-aig`
 * (que trae `limiteAvaluo: { valMin: 5000, valMax: 100000 }`), no inventadas.
 *
 * - Valor asegurado entre USD 5.000 y USD 100.000 (límite real del catálogo,
 *   coincide con "Límite actual para vehículos: $100,000" de la reunión).
 * - Solo cédula o pasaporte: el campo `tipoDocumento` de "Obtener Planes" y
 *   "Creación y Modificación de Cotización" de AIG AUTO solo documenta
 *   "1 cédula, 3 pasaporte" — RUC (persona jurídica) no aparece en ninguna
 *   tabla de parámetros de cotización, solo en la de Emisión (contratante).
 */
export function checkAigEligibility(
  input: AigQuoteRequest,
): { eligible: true } | { eligible: false; reason: string } {
  if (input.client.documentType === "RUC") {
    return { eligible: false, reason: "AIG Auto por API no cotiza personas jurídicas (RUC) en este producto" };
  }

  const value = input.insuredValueCents;
  if (value < AIG_INSURED_VALUE_LIMITS.minCents) {
    return { eligible: false, reason: `Valor asegurado menor al mínimo de AIG (USD ${AIG_INSURED_VALUE_LIMITS.minCents / 100})` };
  }
  if (value > AIG_INSURED_VALUE_LIMITS.maxCents) {
    return { eligible: false, reason: `Valor asegurado mayor al máximo de AIG (USD ${AIG_INSURED_VALUE_LIMITS.maxCents / 100})` };
  }

  return { eligible: true };
}
