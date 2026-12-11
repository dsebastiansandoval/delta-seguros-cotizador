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

/** Solo necesita el documento — recibe el primitivo directo, no el request completo, para poder reusarse desde el prellenado (lookup.actions.ts) sin armar un `EquisuizaQuoteRequest` falso. */
export function buildClientInfoRequest(documentNumber: string): EquisuizaClientInfoRequest {
  return {
    sCodUsuario: env.EQUISUIZA_USER_CODE,
    sValorParametro: documentNumber,
    iTipoParametro: 0,
    bConsultarEstado: false,
    bConsultarLA: false,
    bEnviarEmailLA: false,
  };
}

/**
 * Recibe la cédula/nombres/apellidos ya resueltos por el llamador (ver
 * `EquisuizaQuoteAdapter.quote()`) en vez de un `EquisuizaQuoteRequest`
 * completo — por regla de negocio (confirmada 2026-12-11), a Listas Negras
 * se le manda lo que **Equisuiza** tiene registrado para ese documento
 * (`consultarInformacion`), no lo que el agente escribió en el formulario.
 */
export function buildBlacklistRequest(client: {
  documentNumber: string;
  firstName: string;
  lastName1: string;
  lastName2: string;
}): EquisuizaBlacklistRequest {
  return {
    sUSERCODE: env.EQUISUIZA_USER_CODE,
    sDocId: client.documentNumber,
    sNom1: client.firstName,
    sNom2: "",
    sApe1: client.lastName1,
    sApe2: client.lastName2,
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

/** Solo necesita la placa — mismo motivo que buildClientInfoRequest arriba. */
export function buildVehicleInfoQuery(plate: string): EquisuizaVehicleInfoQuery {
  return { codOrigen: env.EQUISUIZA_ORIGIN_CODE, codUsuario: env.EQUISUIZA_USER_CODE, placa: plate };
}

/**
 * `apiClient` es lo que devolvió Equisuiza en "a) Información Cliente" para
 * este documento (ver `parseClientInfoData` en el adaptador) — regla de
 * negocio confirmada 2026-12-11: "Análisis de Riesgo" se arma con los datos
 * del cliente que las APIs devolvieron, no los de pantalla. `null` cuando
 * Equisuiza no conoce todavía a este cliente (nunca cotizado con ellos):
 * ahí no hay nada de ellos que usar y se cae a `input.client`. Estado
 * civil/género quedan afuera a propósito — esos dos nunca se bloquean ni se
 * prellenan de Equisuiza (ver VehicleColorPicker.tsx / plan de prellenado),
 * así que lo que el agente eligió en pantalla manda.
 */
export function buildRiskRequest(
  input: EquisuizaQuoteRequest,
  apiClient: { firstName: string | null; lastName1: string | null; lastName2: string | null; birthDate: string | null; city: string | null; address: string | null } | null,
): EquisuizaRiskRequest {
  const { client, vehicle } = input;
  const isNatural = client.personType === "NATURAL";
  const apellidos = [apiClient?.lastName1 ?? client.lastName, apiClient?.lastName2].filter(Boolean).join(" ");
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
    aseg_nombres: isNatural ? (apiClient?.firstName ?? client.firstName ?? "") : "",
    aseg_apellidos: isNatural ? apellidos : "",
    aseg_genero: isNatural ? genderForRisk(client.gender) : "",
    aseg_identificacion: client.documentNumber,
    aseg_tipo_dentificacion: isNatural ? "ci" : "ruc",
    aseg_estado_civil: isNatural ? maritalStatusForRisk(client.maritalStatus) : "",
    aseg_fecha_nac: isNatural ? (apiClient?.birthDate ?? client.birthDate ?? "") : "",
    aseg_direccion: apiClient?.address ?? client.address ?? "",
    aseg_ciudad: apiClient?.city ?? client.city ?? "",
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

export function buildRateRequest(
  input: EquisuizaQuoteRequest,
  codes: { codMarca: string; codModeloBase: string },
  codEstadoCivil: number,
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
    // CodEstadoCivil: código numérico de Equisuiza (no una tabla fija de
    // texto→código) — lo resuelve `equisuiza-quote.adapter.ts` leyendo
    // `cli_cod_est_civil` de la respuesta de "a) Información Cliente" para
    // ESTE cliente puntual (confirmado contra staging: CASADO = 2, no 1
    // como asumía este mismo ejemplo del Postman). Acá solo se recibe ya
    // resuelto.
    CodEstadoCivil: codEstadoCivil,
    HijosMayores18: false,
    ValorSugerido: input.commercialValueCents / 100,
    ValorAsistencia: 0,
    CanalVirtual: false,
  };
}

/**
 * CodTarifa/CodTipoProducto/CodSucursal/Ramo/Zona vienen marcados "fijo" en
 * el ejemplo que compartió Equisuiza. Confirmado: con estos mismos valores
 * tal cual, una llamada real a staging (2026-12-05) devolvió una prima
 * válida completa (PrimaNeta/PrimaTotal) — no son solo el ejemplo, funcionan.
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
