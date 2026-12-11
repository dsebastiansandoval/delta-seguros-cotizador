import { env } from "@/lib/env";
import { centsToDollars } from "@/domains/shared/money";
import type { VehicleType } from "@/domains/catalog/vehicle-types";
import type { GeneraliClase, GeneraliQuoteRequest, GeneraliTarificadorRequest, GeneraliZona } from "./generali.types";

/** "Código de producto, enviar por default 89" (PDF del tarificador). */
export const GENERALI_DEFAULT_PRODUCT = "89";

/**
 * Carrocería → clase de Generali (tabla del PDF: 002 AUTO, 003 CAMIONETA,
 * 018 FURGONETA, 015 JEEP). Nuestro selector no tiene furgoneta, así que 018
 * no se usa. SIN CONFIRMAR con Generali si un Station Wagon o un Coupé van
 * como AUTO — es la lectura obvia de la tabla, pero conviene validarlo en la
 * primera prueba real.
 */
const CLASE_BY_VEHICLE_TYPE: Record<VehicleType, GeneraliClase> = {
  HATCHBACK: "002",
  SEDAN: "002",
  COUPE: "002",
  STATION_WAGON: "002",
  PICKUP: "003",
  JEEP: "015",
};

export function claseFor(vehicle: GeneraliQuoteRequest["vehicle"]): GeneraliClase {
  if (vehicle.vehicleType) return CLASE_BY_VEHICLE_TYPE[vehicle.vehicleType];
  // Vehículos viejos sin vehicleType: bodyType solo distingue LIVIANO/PICKUP.
  return vehicle.bodyType === "PICKUP" ? "003" : "002";
}

/**
 * Zona de emisión: el PDF solo documenta Q (Quito), G (Guayaquil) y V
 * (Cuenca). Se deriva de la provincia del vehículo: Guayas → G, Azuay → V,
 * todo lo demás → Q (Delta emite desde Quito). SIN CONFIRMAR con Generali si
 * una provincia distinta de esas tres debe ir siempre a Quito.
 */
export function zonaFor(province: string | null): GeneraliZona {
  if (province === "Guayas") return "G";
  if (province === "Azuay") return "V";
  return "Q";
}

/** Placa en mayúsculas sin espacios/guiones; vacía → "S/P" (sin placa, según el PDF). */
export function placaFor(plate: string): string {
  const clean = plate.replace(/[\s-]/g, "").toUpperCase();
  if (!clean || clean === "S/P" || clean === "SP" || clean === "SINPLACA") return "S/P";
  return clean;
}

export function buildTarificadorRequest(input: GeneraliQuoteRequest): GeneraliTarificadorRequest {
  return {
    datosPoliza: {
      zona: zonaFor(input.vehicle.province),
      producto: env.GENERALI_PRODUCT_CODE,
      usuario: "",
      // Nunca true en esta fase: solo tarificar, sin grabar cotización en el
      // sistema de emisión de Generali (y "usuario" solo aplica si es true).
      grabaCotizacion: "false",
    },
    datosVehiculo: {
      placa: placaFor(input.vehicle.plate),
      // "Valor referencial del vehículo" — se manda la suma asegurada del
      // riesgo (lo mismo que se le manda a AIG como valorAsegurado), para que
      // la prima sea comparable con las demás columnas.
      valor: centsToDollars(input.insuredValueCents),
      // marca/modelo/año se mandan siempre (obligatorios cuando placa es
      // S/P, inofensivos cuando no): Generali no publica un catálogo de
      // marcas/modelos, así que va el texto tal cual lo tiene el cotizador.
      des_marca: input.vehicle.brand.toUpperCase(),
      des_modelo: input.vehicle.model.toUpperCase(),
      anio: input.vehicle.year,
      color: (input.vehicle.color ?? "").toUpperCase(),
      clase: claseFor(input.vehicle),
    },
    datosAsegurado: {
      identificacionTipo: "C",
      identificacion: input.client.documentNumber,
    },
    datosBroker: {
      codigo: env.GENERALI_BROKER_CODE ?? "",
    },
  };
}
