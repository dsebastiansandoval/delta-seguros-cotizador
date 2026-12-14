import type { EquisuizaQuoteRequest } from "./equisuiza.types";

/**
 * Reglas de negocio de Equisuiza para cotizar Autos por API — correo de
 * Danilo/Paola (nov-2026), textual:
 *
 * - No se cotiza a clientes empresa (persona jurídica).
 * - Valor máximo del vehículo: USD 150.000.
 * - Antigüedad máxima: 12 años.
 * - Tolerancia de valor asegurado: ±15% del valor comercial.
 * - Valor máximo de extras: 20% del valor del vehículo.
 * - Tipos de vehículo permitidos: los 6 de `vehicleType` (ver
 *   vehicle-types.ts) — por construcción, cualquier vehículo con
 *   `vehicleType` asignado ya cumple esto, porque el selector del
 *   formulario no ofrece otro valor.
 * - Prima mínima: USD 400 — esta NO se puede chequear acá (depende de la
 *   prima que calcule Equisuiza), se exporta como constante y la aplica
 *   `equisuiza-quote.adapter.ts` después del paso g).
 *
 * Las demás se corren ANTES de llamar cualquier API — si no es elegible, ni
 * se intenta la cadena (ahorra las 6 llamadas, algunas de pago/con cupo
 * limitado). Server-side siempre, nunca solo en el formulario (dinero real).
 */

const MAX_VEHICLE_VALUE_CENTS = 150_000 * 100;
const MAX_VEHICLE_AGE_YEARS = 12;
/** Exportada: el adaptador la reusa para la comprobación real contra `preciopromedio` (ver equisuiza-quote.adapter.ts). */
export const VALUE_TOLERANCE = 0.15;
const MAX_EXTRAS_RATIO = 0.2;
export const MIN_PREMIUM_CENTS = 400 * 100;

export type EligibilityResult = { eligible: true } | { eligible: false; reason: string };

/**
 * RUC real de 13 dígitos cuyo tercer dígito es 6 (sector público) o 9
 * (persona jurídica/privada) — tabla de validación de RUC del SRI. Falla
 * cerrado junto al `personType` del formulario: un cliente marcado NATURAL
 * por error pero con un RUC de empresa no se cuela.
 */
function isCompanyRuc(documentNumber: string): boolean {
  return /^\d{13}$/.test(documentNumber) && (documentNumber[2] === "9" || documentNumber[2] === "6");
}

export function checkEquisuizaEligibility(
  input: EquisuizaQuoteRequest,
  currentYear = new Date().getFullYear(),
): EligibilityResult {
  if (input.client.personType === "JURIDICA" || isCompanyRuc(input.client.documentNumber)) {
    return { eligible: false, reason: "Equisuiza no cotiza por API a clientes empresa (persona jurídica)" };
  }

  if (input.commercialValueCents > MAX_VEHICLE_VALUE_CENTS) {
    return { eligible: false, reason: "Valor del vehículo supera el máximo de Equisuiza (USD 150.000)" };
  }

  const age = currentYear - input.vehicle.year;
  if (age > MAX_VEHICLE_AGE_YEARS) {
    return { eligible: false, reason: `Antigüedad del vehículo (${age} años) supera el máximo de Equisuiza (12 años)` };
  }

  if (input.commercialValueCents > 0) {
    const minAllowed = input.commercialValueCents * (1 - VALUE_TOLERANCE);
    const maxAllowed = input.commercialValueCents * (1 + VALUE_TOLERANCE);
    if (input.insuredValueCents < minAllowed || input.insuredValueCents > maxAllowed) {
      return { eligible: false, reason: "Suma asegurada fuera del ±15% del valor comercial del vehículo" };
    }

    if (input.extrasValueCents > input.commercialValueCents * MAX_EXTRAS_RATIO) {
      return { eligible: false, reason: "Valor de extras supera el 20% del valor del vehículo" };
    }
  }

  return { eligible: true };
}
