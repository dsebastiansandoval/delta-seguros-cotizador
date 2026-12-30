import type { AtlantidaQuoteRequest } from "./atlantida.types";

/**
 * Reglas de elegibilidad de Atlántida por API — solo lo que el PDF documenta
 * explícitamente en la tabla de parámetros (los apéndices con los catálogos
 * completos de enums llegaron dañados, ver atlantida.types.ts): cédula ("C")
 * es el único tipo de identificación que confirman los 2 ejemplos reales, y
 * solo vehículos usados por placa — nuestro esquema no tiene un campo RAMV
 * para vehículos nuevos sin placa todavía.
 */
export function checkAtlantidaEligibility(input: AtlantidaQuoteRequest): { eligible: true } | { eligible: false; reason: string } {
  if (input.client.personType === "JURIDICA" || input.client.documentType === "RUC") {
    return { eligible: false, reason: "Atlántida por API solo cotiza con cédula (no RUC)" };
  }
  if (input.client.documentType === "PASAPORTE") {
    return { eligible: false, reason: "Atlántida por API solo cotiza con cédula (no pasaporte)" };
  }
  if (!/^\d{10}$/.test(input.client.documentNumber)) {
    return { eligible: false, reason: "Cédula del cliente inválida para Atlántida (10 dígitos)" };
  }
  if (!/^[A-Z0-9]{6,7}$/.test(input.vehicle.plate.replace(/[\s-]/g, "").toUpperCase())) {
    return { eligible: false, reason: "Placa inválida para Atlántida (debe tener 6-7 caracteres)" };
  }
  if (!(input.insuredValueCents > 0)) {
    return { eligible: false, reason: "Falta la suma asegurada del vehículo" };
  }
  return { eligible: true };
}
