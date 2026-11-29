import { centsToDollars } from "@/domains/shared/money";
import { AIG_COLOR_CODE, AIG_DOCUMENT_TYPE_CODE, AIG_GENDER_CODE, AIG_MARITAL_STATUS, AIG_PROVINCE_CODE } from "./aig-identity";
import { AIG_FUEL_TYPE_CODE } from "@/domains/catalog/fuel-types";
import type { AigPlanesAutoRequest, AigPlanesKmRequest, AigQuoteRequest, AigVehicleCatalogMatch } from "./aig.types";

/** `null` cuando el color no tiene coincidencia exacta en el catálogo real de AIG (40 colores, ver aig-identity.ts). */
function resolveAigColorCode(color: string | null): number | null {
  if (!color) return null;
  return AIG_COLOR_CODE[color.toUpperCase().trim()] ?? null;
}

/** dd/mm/aaaa — formato que piden ambos productos (confirmado en las tablas de parámetros del manual). */
function toAigDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

function provinceCode(province: string | null): number | null {
  if (!province) return null;
  return AIG_PROVINCE_CODE[province] ?? null;
}

function clientCommonFields(input: AigQuoteRequest) {
  const marital = input.client.maritalStatus ? AIG_MARITAL_STATUS[input.client.maritalStatus] : null;
  return {
    cedula: input.client.documentNumber,
    nombre: input.client.fullName,
    fechaNacimiento: input.client.birthDate ? toAigDate(input.client.birthDate) : "",
    estadoCivil: marital?.label ?? "",
    codigoEstadoCivil: marital?.code ?? 1,
    genero: input.client.gender ?? "",
    codigoGenero: input.client.gender ? AIG_GENDER_CODE[input.client.gender] : "",
    tipoDocumento: AIG_DOCUMENT_TYPE_CODE[input.client.documentType] ?? 1,
  };
}

export function buildPlanesAutoRequest(
  input: AigQuoteRequest,
  correoUsuario: string,
  catalogMatch: AigVehicleCatalogMatch,
): AigPlanesAutoRequest {
  const province = provinceCode(input.vehicle.province) ?? 19; // Pichincha como respaldo (no debería pasar: provincia es obligatoria en el formulario)
  const client = clientCommonFields(input);
  return {
    empresa: "AIGMETROPOLITANA",
    plataforma: "WEB",
    correoUsuario,
    datosProducto: {
      modelo: input.vehicle.model,
      modCodigoCore: catalogMatch.modCodigoCore,
      clase: catalogMatch.clase,
      tipoCombustible: input.vehicle.fuelType ? AIG_FUEL_TYPE_CODE[input.vehicle.fuelType] : "Gasolina",
      modCodTipoVehiculo: catalogMatch.modCodTipoVehiculo,
      marca: input.vehicle.brand,
      marCodigoCore: catalogMatch.marCodigoCore,
      anio: String(input.vehicle.year),
      tipo: "PERSONAL",
      placa: input.vehicle.plate,
      datosAccesorios: { accesorios: [], valorAccesorios: String(centsToDollars(input.extrasValueCents)) },
      rastreoSatelital: false,
      valorAsegurado: String(centsToDollars(input.insuredValueCents)),
      color: String(resolveAigColorCode(input.vehicle.color) ?? ""),
    },
    datosCliente: {
      ...client,
      codigoTerritorio: province,
      provCodigoCore: province,
      paiCodigoCore: "1",
    },
  };
}

export function buildPlanesKmRequest(
  input: AigQuoteRequest,
  correoUsuario: string,
  catalogMatch: AigVehicleCatalogMatch,
): AigPlanesKmRequest {
  const province = provinceCode(input.vehicle.province) ?? 19;
  const client = clientCommonFields(input);
  return {
    empresa: "AIGMETROPOLITANA",
    plataforma: "WEB",
    correoUsuario,
    codigoProductoEspecial: "vehiculosKilometrosPaquete",
    datosProducto: {
      modelo: input.vehicle.model,
      modCodigoCore: catalogMatch.modCodigoCore,
      clase: catalogMatch.clase,
      modCodTipoVehiculo: catalogMatch.modCodTipoVehiculo,
      marca: input.vehicle.brand,
      marCodigoCore: catalogMatch.marCodigoCore,
      motor: "",
      chasis: "",
      anio: String(input.vehicle.year),
      tipo: "PERSONAL",
      placa: input.vehicle.plate,
      datosAccesorios: { accesorios: [], valorAccesorios: String(centsToDollars(input.extrasValueCents)) },
      rastreoSatelital: false,
      valorAsegurado: centsToDollars(input.insuredValueCents),
      color: String(resolveAigColorCode(input.vehicle.color) ?? ""),
      autoConcesionaria: false,
      deducible: "",
      rc: "",
      provCodigoCore: String(province),
    },
    datosCliente: {
      ...client,
      codigoTerritorio: province,
      provCodigoCore: province,
      paiCodigoCore: "1",
    },
  };
}
