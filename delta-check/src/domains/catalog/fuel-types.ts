/**
 * Tipo de combustible del vehículo — AIG lo volvió obligatorio en v1.1 de su
 * manual (23-jun-2026) para "Obtener Planes" y "Creación y Modificación de
 * Cotización" de AIG AUTO (catálogo real: site/catalogo-tipo-combustible).
 * El Cotizador no capturaba este dato antes de esta integración.
 */
export const FUEL_TYPE_OPTIONS: Array<[value: string, label: string]> = [
  ["GASOLINA", "Gasolina"],
  ["DIESEL", "Diésel"],
  ["HIBRIDO", "Híbrido"],
  ["ELECTRICO", "Eléctrico"],
];

export type FuelType = (typeof FUEL_TYPE_OPTIONS)[number][0];

/** Código textual que AIG espera en `datosProducto.tipoCombustible` (catálogo real, ver codCore). */
export const AIG_FUEL_TYPE_CODE: Record<FuelType, string> = {
  GASOLINA: "Gasolina",
  DIESEL: "Diesel",
  HIBRIDO: "Hibrido",
  ELECTRICO: "Electrico",
};
