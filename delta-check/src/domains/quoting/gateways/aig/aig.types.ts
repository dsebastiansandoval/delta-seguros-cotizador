import type { VehicleType } from "@/domains/catalog/vehicle-types";
import type { FuelType } from "@/domains/catalog/fuel-types";

/**
 * Tipos de la integración con AIG (Metropolitana) — Autos, productos iGAuto
 * (AIG AUTO) y Kilómetros Paquete, cotización por API. A diferencia de
 * Equisuiza, acá los nombres de campo y las respuestas SÍ vienen confirmados
 * campo a campo: del Postman real "AIG EC - WEB SERVICES AUTO" (con
 * respuestas de ejemplo guardadas en cada request) y del "Manual de Usuario
 * WebServices AUTO" v1.1 (48 páginas, con tablas de parámetros y respuesta
 * para cada endpoint). No hay ningún campo adivinado acá.
 *
 * Alcance de esta primera pasada: solo "Obtener Planes" de ambos productos
 * (da el precio completo sin necesidad de crear un carrito/idCarrito) — ni
 * "Crear cotización" ni "Emisión" están implementados todavía (confirmado
 * con David: por ahora solo cotizar/comparar precio, no emitir).
 */

/** Lo que ya tenemos en nuestra propia BD (clients/vehicles) — entrada a todo el flujo. */
export type AigQuoteRequest = {
  client: {
    documentType: "CEDULA" | "RUC" | "PASAPORTE";
    documentNumber: string;
    fullName: string; // AIG pide un solo campo "nombre" (sin separar apellidos) en Obtener Planes
    gender: "MASCULINO" | "FEMENINO" | null;
    maritalStatus: "CASADO" | "DIVORCIADO" | "SOLTERO" | "UNION_DE_HECHO" | "VIUDO" | null;
    birthDate: string | null; // YYYY-MM-DD
  };
  vehicle: {
    plate: string;
    brand: string;
    model: string;
    year: number;
    // No lo usa ni aig-request-builder.ts ni aig-catalog-client.ts — la
    // clasificación real (modCodTipoVehiculo/clase) viene del match de
    // marca+modelo contra el catálogo de AIG, no de este campo. Nullable
    // porque vehicles.vehicleType (DB) también lo es.
    vehicleType: VehicleType | null;
    fuelType: FuelType | null;
    color: string | null;
    province: string | null; // nombre tal como lo guarda vehicles.province
    /**
     * Homologación marca+modelo ya resuelta contra el catálogo de AIG (ver
     * useAigVehicleLookup.ts y vehicles.aigMarCodigoCore/etc). Si viene, el
     * adaptador se salta `resolveAigVehicleCatalog`; si no, la resuelve él
     * mismo (mismo resultado final, solo 2 llamadas HTTP más).
     */
    cachedCatalogMatch?: AigVehicleCatalogMatch | null;
  };
  insuredValueCents: number;
  extrasValueCents: number;
};

// --- Generar Token — GET ws-broker/generar-token-por-correo ---
export type AigTokenResponse = { error: boolean; token: string };

// --- Catálogos en vivo (marca/modelo, el resto está hardcodeado en aig-identity.ts) ---
export type AigMarca = { marCodigoCore: number; marNombre: string };
export type AigModelo = {
  modCodigoCore: number;
  modNombre: string;
  modCodTipoVehiculo: number;
  marCodigoCore: number;
  clase: string;
};

/** Resultado de homologar marca+modelo contra el catálogo real de AIG (ver aig-catalog-client.ts). */
export type AigVehicleCatalogMatch = {
  marCodigoCore: number;
  modCodigoCore: number;
  modCodTipoVehiculo: number;
  clase: string;
};

/** Una opción candidata cuando hay ambigüedad (ver AigVehicleCatalogResolution) — `label` es el `modNombre` real de AIG, para que el agente elija a ojo. */
export type AigVehicleCatalogCandidate = { label: string; match: AigVehicleCatalogMatch };

/**
 * Resultado de `resolveAigVehicleCatalog` — "plan B" cuando no hay match
 * exacto: en vez de fallar siempre igual, distingue el caso real de
 * ambigüedad (2+ candidatos posibles, p.ej. TM/TA del mismo trim) de un
 * "no existe" genuino, para que la UI pueda ofrecerle los candidatos al
 * agente (ver useAigVehicleLookup.ts) en vez de solo mostrar "no reconoce".
 */
export type AigVehicleCatalogResolution =
  | { status: "MATCHED"; match: AigVehicleCatalogMatch }
  | { status: "AMBIGUOUS"; candidates: AigVehicleCatalogCandidate[] }
  | { status: "NOT_FOUND" };

// --- Obtener Planes — POST ws-broker/planes-aig-auto (iGAuto) ---
export type AigPlanesAutoRequest = {
  empresa: "AIGMETROPOLITANA";
  plataforma: "WEB";
  correoUsuario: string;
  datosProducto: {
    modelo: string;
    modCodigoCore: number;
    clase: string;
    tipoCombustible: string;
    modCodTipoVehiculo: number;
    marca: string;
    marCodigoCore: number;
    anio: string;
    tipo: "PERSONAL";
    placa: string;
    datosAccesorios: { accesorios: string[]; valorAccesorios: string };
    rastreoSatelital: boolean;
    valorAsegurado: string;
    color: string;
  };
  datosCliente: {
    tipoDocumento: number;
    cedula: string;
    nombre: string;
    fechaNacimiento: string; // dd/mm/aaaa
    estadoCivil: string;
    genero: string;
    codigoGenero: string;
    codigoEstadoCivil: number;
    codigoTerritorio: number;
    provCodigoCore: number;
    paiCodigoCore: "1";
  };
};

export type AigPlanCobertura = {
  titulo: string;
  check: boolean;
  descripcion: string;
  limite: { titulo: string; subTitulo: string };
};

export type AigPlan = {
  titulo: string;
  codigo: "responsabilidadCivil" | "perdidaTotalRC" | "fullCobertura" | string;
  color: string;
  secuencial: number;
  visible: boolean;
  planIdeal: string;
  planDescripcion: string;
  coberturas: AigPlanCobertura[];
  coberturasAdicionales?: unknown[];
  primaTotal: number;
  valorTotal: {
    prima_neta_anual_full_cobertura: number;
    super_bancos_Full_Cobertura: number;
    seguro_campesino_Full_Cobertura: number;
    derecho_emision_Full_Cobertura: number;
    iva_Full_Cobertura: number;
    primaTotal_Full_Cobertura: number;
  };
  deducible: string;
  limiteRC: string;
  porcentajeDeducibleOdTotalDanio: string;
  porcentajeDeducibleTotalTheftRobo: string;
};

export type AigPlanesAutoResponse = { transaccion: boolean; planes: AigPlan[] };

// --- Obtener Planes — POST ws-broker/planes-km (Kilómetros Paquete) ---
export type AigPlanesKmRequest = {
  empresa: "AIGMETROPOLITANA";
  plataforma: "WEB";
  correoUsuario: string;
  codigoProductoEspecial: "vehiculosKilometrosPaquete";
  datosProducto: {
    modelo: string;
    modCodigoCore: number;
    clase: string;
    modCodTipoVehiculo: number;
    marca: string;
    marCodigoCore: number;
    motor: string;
    chasis: string;
    anio: string;
    tipo: "PERSONAL";
    placa: string;
    datosAccesorios: { accesorios: string[]; valorAccesorios: string };
    rastreoSatelital: boolean;
    valorAsegurado: number;
    color: string;
    autoConcesionaria: boolean;
    deducible: string;
    rc: string;
    provCodigoCore: string;
  };
  datosCliente: {
    cedula: string;
    nombre: string;
    fechaNacimiento: string; // dd/mm/aaaa
    estadoCivil: string;
    codigoEstadoCivil: number;
    genero: string;
    codigoGenero: string;
    codigoTerritorio: number;
    provCodigoCore: number;
    paiCodigoCore: "1";
    tipoDocumento: number;
  };
};

export type AigKmPlan = {
  codigo: "300" | "600" | "900" | "1500" | "3000" | "5000" | "7500" | "10000" | string;
  vigenciaMeses: string;
  vigenciaDias: string;
  plan: string;
  valor: string;
  valorImpuestos: string;
  valorPrimaNeta: string;
  deducible: string;
  limiteRC: string;
  porcentajeDeducibleOdTotalDanio?: string;
  porcentajeDeducibleTotalTheftRobo?: string;
};

export type AigPlanesKmResponse = { transaccion: boolean; arrayPlanes: AigKmPlan[] };

/** Resultado normalizado — "QUOTED" trae ambos productos (lo que se haya podido cotizar de cada uno). */
export type AigQuoteResult =
  | { status: "NOT_CONFIGURED" }
  | { status: "INELIGIBLE"; reason: string }
  | { status: "ERROR"; step: string; message: string }
  | {
      status: "QUOTED";
      igAuto: AigPlan[] | null; // null si ese producto específico falló (p.ej. no soporta el tipo de vehículo)
      km: AigKmPlan[] | null;
      raw: { igAuto?: unknown; km?: unknown; vehicleMatch?: AigVehicleCatalogMatch };
    };
