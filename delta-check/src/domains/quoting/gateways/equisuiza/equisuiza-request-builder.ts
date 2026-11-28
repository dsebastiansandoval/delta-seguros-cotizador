import { env } from "@/lib/env";
import { EQUISUIZA_VEHICLE_TYPE_CODE, EQUISUIZA_VEHICLE_TYPE_LABEL } from "@/domains/catalog/vehicle-types";
import { EQUISUIZA_IDENTITY } from "./equisuiza-identity";
import type {
  EquisuizaActivePolicyQuery,
  EquisuizaBlacklistRequest,
  EquisuizaClientInfoRequest,
  EquisuizaFinalPremiumRequest,
  EquisuizaQuoteRequest,
  EquisuizaRateRequest,
  EquisuizaRiskRequest,
  EquisuizaVehicleInfoQuery,
} from "./equisuiza.types";

/** CASADO/DIVORCIADO/SOLTERO/VIUDO coinciden; UNION_DE_HECHO es "UNION LIBRE" para Equisuiza (hoja Antifraude). */
function maritalStatusForRisk(status: EquisuizaQuoteRequest["client"]["maritalStatus"]): EquisuizaRiskRequest["aseg_estado_civil"] {
  if (!status) return "";
  if (status === "UNION_DE_HECHO") return "UNION LIBRE";
  return status;
}

function genderForRisk(gender: EquisuizaQuoteRequest["client"]["gender"]): EquisuizaRiskRequest["aseg_genero"] {
  if (gender === "MASCULINO") return "Masculino";
  if (gender === "FEMENINO") return "Femenino";
  return "";
}

function age(birthDate: string | null, today = new Date()): number {
  if (!birthDate) return 0;
  const [y, m, d] = birthDate.split("-").map(Number);
  let years = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) years -= 1;
  return years;
}

export function buildClientInfoRequest(input: EquisuizaQuoteRequest): EquisuizaClientInfoRequest {
  return {
    sCodUsuario: env.EQUISUIZA_USER_CODE,
    sValorParametro: input.client.documentNumber,
    iTipoParametro: 0,
    bConsultarEstado: false,
    bConsultarLA: false,
    bEnviarEmailLA: false,
  };
}

export function buildBlacklistRequest(input: EquisuizaQuoteRequest): EquisuizaBlacklistRequest {
  const { firstName, lastName } = input.client;
  return {
    sUSERCODE: env.EQUISUIZA_USER_CODE,
    sDocId: input.client.documentNumber,
    sNom1: firstName ?? "",
    sNom2: "",
    sApe1: lastName ?? "",
    sApe2: "",
    sOrigen: env.EQUISUIZA_ORIGIN_CODE,
    bEnviarEmailCumplimiento: true,
    sTipoTransaccion: "COTIZACION",
    sBroker: EQUISUIZA_IDENTITY.brokerName,
    sFiguraPersona: "asegurado",
    sEjComercial: EQUISUIZA_IDENTITY.commercialExecName,
    sUserEmail: EQUISUIZA_IDENTITY.commercialExecEmail,
    cod_Aseg: 0,
  };
}

export function buildActivePolicyQuery(input: EquisuizaQuoteRequest): EquisuizaActivePolicyQuery {
  return { placa: input.vehicle.plate, codUsuario: env.EQUISUIZA_USER_CODE };
}

export function buildVehicleInfoQuery(input: EquisuizaQuoteRequest): EquisuizaVehicleInfoQuery {
  return { codOrigen: env.EQUISUIZA_ORIGIN_CODE, codUsuario: env.EQUISUIZA_USER_CODE, placa: input.vehicle.plate };
}

export function buildRiskRequest(input: EquisuizaQuoteRequest): EquisuizaRiskRequest {
  const { client, vehicle } = input;
  const isNatural = client.personType === "NATURAL";
  return {
    tipo_endoso: "COTIZACION",
    ramo: "TODO RIESGO DE VEHICULOS",
    app_user: env.EQUISUIZA_USER_CODE,
    negocio: "INDIVIDUAL",
    tipo_persona: isNatural ? "Natural" : "Juridica",
    canal: EQUISUIZA_IDENTITY.channel,
    tipo_agente: "TRUE",
    nombre_agente: EQUISUIZA_IDENTITY.brokerName,
    ciudad_agente: "QUITO",
    cod_tipo_agente: EQUISUIZA_IDENTITY.agentTypeCode,
    cod_agente: EQUISUIZA_IDENTITY.agentCode,
    aseg_nombres: isNatural ? (client.firstName ?? "") : "",
    aseg_apellidos: isNatural ? (client.lastName ?? "") : "",
    aseg_genero: isNatural ? genderForRisk(client.gender) : "",
    aseg_identificacion: client.documentNumber,
    aseg_tipo_dentificacion: isNatural ? "ci" : "ruc",
    aseg_estado_civil: isNatural ? maritalStatusForRisk(client.maritalStatus) : "",
    aseg_fecha_nac: isNatural ? (client.birthDate ?? "") : "",
    aseg_direccion: client.address ?? "",
    aseg_ciudad: client.city ?? "",
    aseg_nacionalidad: "ECUATORIANA",
    aseg_telefono: "",
    aseg_celular: client.phone ?? "",
    aseg_email: client.email ?? "",
    aseg_cta_ban: "",
    aseg_titular_cta_ban: "",
    aseg_tipo_cta_ban: "",
    aseg_compania: !isNatural ? (client.businessName ?? "") : "",
    aseg_ruc_compania: !isNatural ? client.documentNumber : "",
    vh_tipo: EQUISUIZA_VEHICLE_TYPE_LABEL[vehicle.vehicleType],
    vh_marca: vehicle.brand,
    vh_modelo: vehicle.model,
    vh_anio_fab: String(vehicle.year),
    vh_cilindraje: "0",
    vh_chasis: vehicle.chassis ?? "",
    vh_placa: vehicle.plate,
    vh_inspeccion: "FALSE",
    num_cotizacion: "",
    num_poliza: "0",
    num_endoso: "0",
    id_pv: "0",
    fecha_emision: new Date().toISOString().slice(0, 10),
    fecha_fin_vigencia: "",
    fecha_ini_vigencia: new Date().toISOString().slice(0, 10),
    fecha_fin_vigencia_ren: "",
    nombre_producto: "TODO RIESGO VEHICULOS",
    tipo_uso: "PRIVADO",
    pol_estado: "COTIZACION",
    coberturas: "",
    suma_asegurada: String(input.insuredValueCents / 100),
    prima: "0",
    conducto_pago: "",
    plan_pago: "",
  };
}

/**
 * CodMarca/CodModeloBase son el catálogo interno de marca/modelo de
 * Equisuiza (números, ej. "359"/"243" para GREAT WALL/HAVAL H6 en su
 * ejemplo) — no vienen en el Postman que compartieron ni existe todavía un
 * mapeo marca/modelo texto → código acá. Sin eso no se puede armar el
 * request real de la tasa comercial.
 *
 * TODO(equisuiza): pedirle a Danilo el catálogo de marca/modelo de
 * Equisuiza (o el endpoint para consultarlo) y completar esto antes de
 * habilitar el paso f) en `equisuiza-quote.adapter.ts`.
 */
export function resolveEquisuizaVehicleCatalogCodes(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- firma final queda así una vez exista el catálogo real
  brand: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- idem
  model: string,
): { codMarca: string; codModeloBase: string } | null {
  return null;
}

export function buildRateRequest(
  input: EquisuizaQuoteRequest,
  codes: { codMarca: string; codModeloBase: string },
): EquisuizaRateRequest {
  const { vehicle } = input;
  return {
    Token: "ventas_en_linea",
    ValorAsegurado: input.insuredValueCents / 100,
    Extras: input.extrasValueCents / 100,
    TipoNegocio: "I",
    CodMarca: codes.codMarca,
    CodModeloBase: codes.codModeloBase,
    CodTipoVehiculo: String(EQUISUIZA_VEHICLE_TYPE_CODE[vehicle.vehicleType]),
    AnioVehiculo: vehicle.year,
    CodSucursal: 1,
    AjusteIBNR: 0,
    MetodoCalculo: 3,
    Edad: age(input.client.birthDate),
    CodSexo: input.client.gender === "FEMENINO" ? "F" : "M",
    // TODO(equisuiza): CodEstadoCivil es un código numérico de Equisuiza
    // (no vino su tabla 1=?/2=?/...) — queda fijo en 1 hasta confirmarlo
    // contra una respuesta real de staging.
    CodEstadoCivil: 1,
    HijosMayores18: false,
    ValorSugerido: input.commercialValueCents / 100,
    ValorAsistencia: 0,
    CanalVirtual: false,
  };
}

/**
 * CodTarifa/CodTipoProducto/CodSucursal/Ramo/Zona vienen marcados "fijo" en
 * el ejemplo que compartió Equisuiza — se asume que no cambian por
 * corredor/producto (todo riesgo vehículos), pero falta confirmarlo contra
 * una respuesta real de staging antes de producción.
 */
export function buildFinalPremiumRequest(input: EquisuizaQuoteRequest, ratePercent: number): EquisuizaFinalPremiumRequest {
  return {
    Token: "ventas_en_linea",
    CodTarifa: 12104,
    CodTipoProducto: 19,
    CodSucursal: 1,
    Ramo: 4,
    Zona: 1,
    ValorSugerido: input.commercialValueCents / 100,
    ValorAccesorios: input.extrasValueCents / 100,
    Validez: 12,
    TipoValidez: 2,
    TipoDescuento: 0,
    ValorDescuento: 0,
    Tasa: ratePercent,
  };
}
