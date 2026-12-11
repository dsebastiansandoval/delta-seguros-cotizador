import type { GeneraliQuoteRequest } from "./generali.types";

/**
 * Reglas de elegibilidad de Generali por API — solo lo que el PDF del
 * tarificador dice explícitamente (no hay correo de reglas de negocio como
 * el de Equisuiza todavía):
 *
 * - `identificacionTipo` solo documenta "C = Cédula": sin RUC ni pasaporte,
 *   así que personas jurídicas y pasaportes quedan a mano por ahora.
 * - El API "permite cotizar pólizas nuevas de vehículos" con un solo
 *   producto documentado (89, por default) — no hay producto documentado
 *   para "Solo pérdida total" ni para Auto x Km.
 *
 * Valor máximo, antigüedad, tolerancias y prima mínima: pendientes de
 * confirmar con Generali (Pamela Caviedes) antes de producción.
 */
export function checkGeneraliEligibility(
  input: GeneraliQuoteRequest,
): { eligible: true } | { eligible: false; reason: string } {
  if (input.client.personType === "JURIDICA" || input.client.documentType === "RUC") {
    return { eligible: false, reason: "Generali por API solo cotiza con cédula (no RUC)" };
  }
  if (input.client.documentType === "PASAPORTE") {
    return { eligible: false, reason: "Generali por API solo cotiza con cédula (no pasaporte)" };
  }
  if (!/^\d{10}$/.test(input.client.documentNumber)) {
    return { eligible: false, reason: "Cédula del cliente inválida para Generali (10 dígitos)" };
  }
  if (input.coverageType === "SOLO_PERDIDA_TOTAL") {
    return { eligible: false, reason: "Generali por API solo cotiza Todo riesgo (producto 89)" };
  }
  if (!(input.insuredValueCents > 0)) {
    return { eligible: false, reason: "Falta la suma asegurada del vehículo" };
  }
  return { eligible: true };
}
