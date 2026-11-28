/**
 * Carrocería real del vehículo (`vehicles.vehicleType`) — selector único
 * "Tipo" en el formulario de Autos. Los 6 valores son exactamente los que
 * Equisuiza acepta para cotizar por API (correo de Danilo/Paola, nov-2026):
 * únicos tipos permitidos, con su código interno de Equisuiza.
 */
export const VEHICLE_TYPE_OPTIONS: Array<[value: string, label: string]> = [
  ["HATCHBACK", "Hatchback"],
  ["SEDAN", "Sedán"],
  ["COUPE", "Coupé"],
  ["STATION_WAGON", "Station Wagon"],
  ["PICKUP", "Pickup"],
  ["JEEP", "Jeep"],
];

export type VehicleType = (typeof VEHICLE_TYPE_OPTIONS)[number][0];

/** Código de tipo de vehículo del catálogo de Equisuiza — tabla del correo de Danilo (nov-2026). */
export const EQUISUIZA_VEHICLE_TYPE_CODE: Record<VehicleType, number> = {
  HATCHBACK: 76,
  SEDAN: 77,
  COUPE: 79,
  STATION_WAGON: 80,
  PICKUP: 82,
  JEEP: 94,
};

/** Nombre que espera el campo `vh_tipo` del API de riesgo/antifraude de Equisuiza (texto, no código). */
export const EQUISUIZA_VEHICLE_TYPE_LABEL: Record<VehicleType, string> = {
  HATCHBACK: "HATCHBACK",
  SEDAN: "SEDAN",
  COUPE: "COUPE",
  STATION_WAGON: "STATION WAGON",
  PICKUP: "PICKUP",
  JEEP: "JEEP",
};
