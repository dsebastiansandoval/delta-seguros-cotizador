import type { VehicleType } from "@/domains/catalog/vehicle-types";

/**
 * Tipos de la integración con Equisuiza (SESA) — Autos, cotización por API.
 * Los nombres de campo de cada *Request vienen literal del Postman
 * "Integración Corredores Quintana & Pacheco" que compartió Equisuiza
 * (mismo formato para cualquier corredor, solo cambian los valores de
 * identidad) — no se inventó ningún nombre de campo.
 *
 * El Postman no trae ejemplos de respuesta para ninguna llamada salvo
 * Antifraude (documentada aparte en "Documentación API Antifraude.xlsx") —
 * las otras 6 se confirmaron recién probando contra staging con datos
 * reales (2026-12-05): Información Cliente, Listas Negras, Póliza Vigente,
 * Información de Vehículo, Cálculo de Tasa y Cotización Final. Quedan
 * tipadas acá tal cual se vieron. `equisuiza-quote.adapter.ts` las sigue
 * parseando de forma defensiva (nunca asumir que la forma no cambia), pero
 * ya no son una suposición por convención.
 */

export type EquisuizaDocumentType = "CEDULA" | "RUC" | "PASAPORTE";

/** Lo que ya tenemos en nuestra propia BD (clients/vehicles) — entrada a todo el flujo. */
export type EquisuizaQuoteRequest = {
  client: {
    documentNumber: string;
    personType: "NATURAL" | "JURIDICA";
    firstName: string | null;
    lastName: string | null;
    businessName: string | null;
    gender: "MASCULINO" | "FEMENINO" | null;
    maritalStatus: "CASADO" | "DIVORCIADO" | "SOLTERO" | "UNION_DE_HECHO" | "VIUDO" | null;
    birthDate: string | null; // YYYY-MM-DD
    email: string | null;
    phone: string | null;
    city: string | null;
    address: string | null;
    /**
     * `cli_cod_est_civil` ya resuelto por Equisuiza para este cliente —
     * prellenado al armar "Nueva cotización" (ver useEquisuizaClientLookup.ts
     * y clients.equisuizaCodEstadoCivil). Si viene, el adaptador se salta
     * la llamada a "a) Información Cliente" por completo; si no, la hace él
     * mismo (mismo resultado final, solo una llamada HTTP más).
     */
    cachedCodEstadoCivil?: number | null;
  };
  vehicle: {
    plate: string;
    brand: string;
    model: string;
    year: number;
    vehicleType: VehicleType;
    chassis: string | null;
    /**
     * Catálogo marca/modelo/tipo ya resuelto por placa (ver
     * useEquisuizaVehicleLookup.ts y vehicles.equisuizaCodMarca/Base/Tipo). Si
     * viene, el adaptador se salta "d) Información de Vehículo"; si no, la
     * hace él mismo. `codTipo` es `null` para catálogos resueltos antes de
     * que este campo existiera — ahí no se puede filtrar pesados/motos sin
     * volver a llamar.
     */
    cachedCatalogCodes?: { codMarca: string; codModeloBase: string; codTipo: string | null } | null;
    /** `preciopromedio` cacheado (ver vehicles.equisuizaPrecioPromedioCents) — referencia real para la tolerancia ±15%, no `commercialValueCents`. */
    cachedPrecioPromedioCents?: number | null;
  };
  /** Valor comercial del vehículo (lo que se usa para la tolerancia ±15% y el tope de extras). */
  commercialValueCents: number;
  /** Suma asegurada elegida por el agente — puede diferir del valor comercial dentro de ±15%. */
  insuredValueCents: number;
  extrasValueCents: number;
};

// a) Información Cliente — GET/POST consultarInformacion
export type EquisuizaClientInfoRequest = {
  sCodUsuario: string;
  sValorParametro: string; // cédula/RUC
  iTipoParametro: number; // 0 = cédula, según el ejemplo del Postman
  bConsultarEstado: boolean;
  bConsultarLA: boolean;
  bEnviarEmailLA: boolean;
};

/**
 * Respuesta real de "a) Información Cliente" (confirmada contra staging,
 * 2026-12-05, cliente real) — `cli_cod_est_civil` alimenta CodEstadoCivil
 * (ver equisuiza-request-builder.ts); `cli_nombre`/`cli_apellido1`/
 * `cli_apellido2`/`cli_fec_nacimiento`/`cli_dir_ciudad`/`cli_dir_detalle`
 * prellenan (y bloquean) Nombres/Apellidos/Fecha de nacimiento/Ciudad/
 * Dirección; `cli_est_civil`/`cli_genero` solo SUGIEREN Estado civil y
 * Género (ver useEquisuizaClientLookup.ts) — el resto de campos no se
 * necesita todavía. `data: null` con `codigo !== 200` significa que
 * Equisuiza no conoce a este cliente (el adaptador usa un default sin
 * confirmar para el estado civil en ese caso, y simplemente no prellena/
 * sugiere nada más).
 */
export type EquisuizaClientInfoResponse = {
  data:
    | {
        cli_cod_est_civil?: number;
        cli_nombre?: string;
        cli_apellido1?: string;
        cli_apellido2?: string;
        cli_fec_nacimiento?: string;
        cli_dir_ciudad?: string;
        cli_dir_detalle?: string;
        cli_est_civil?: string;
        cli_genero?: string;
        [key: string]: unknown;
      }
    | null;
  codigo: number;
  mensaje: string;
};

// b) Listas Negras — POST cliente-lista-negra-avanzado
export type EquisuizaBlacklistRequest = {
  sUSERCODE: string;
  sDocId: string;
  sNom1: string;
  sNom2: string;
  sApe1: string;
  sApe2: string;
  sOrigen: string;
  bEnviarEmailCumplimiento: boolean;
  sTipoTransaccion: "COTIZACION" | "EMISION" | "INSPECCION" | "RENOVACION" | "INCLUSION";
  sBroker: string;
  sFiguraPersona: "asegurado";
  sEjComercial: string;
  sUserEmail: string;
  cod_Aseg: number;
};

// c) Validar Póliza Vigente — GET validarVigencia?placa=...&codUsuario=...
export type EquisuizaActivePolicyQuery = { placa: string; codUsuario: string };

// d) Información de Vehículo — GET datosVehiculo?codOrigen=...&codUsuario=...&placa=...
export type EquisuizaVehicleInfoQuery = { codOrigen: string; codUsuario: string; placa: string };

/**
 * Respuesta real de `datosVehiculo` (confirmada contra staging, 2026-12-05,
 * placa real) — trae el catálogo interno de marca/modelo de Equisuiza para
 * ESE vehículo puntual (`cod_marca`/`cod_modelo`), que es lo que alimenta
 * `CodMarca`/`CodModeloBase` en el paso f). No es un catálogo estático que
 * haya que pedirle a Danilo: se resuelve por placa, uno por uno. `data: null`
 * con `codigo !== 200` significa que esa placa no está registrada en el
 * sistema de Equisuiza (no se puede calcular la tasa para ese vehículo).
 *
 * La respuesta real trae varios campos más de los que se tipan explícito
 * (`[key: string]: unknown`) — `color`, `anio` y `preciopromedio` sí se
 * aprovechan (ver `lookupEquisuizaVehicleCatalog`). El Postman no documenta
 * respuestas; Danilo había confirmado por escrito (reunión/transcript,
 * 2026-12-10) que `precioventa` era la referencia oficial para la tolerancia
 * ±15%, PERO se corrigió el 2026-12-11 comparando en vivo contra el portal
 * real de Equisuiza (capturas de David, vehículo de prueba PFI3064): el
 * MIN/centro/MAX que muestra su propio portal ($43.452/$51.120/$58.788)
 * coincide exacto con `preciopromedio` (51120.0000), no con `precioventa`
 * (43500.0000) — `preciopromedio` es el campo real que usa su sistema.
 * Pendiente confirmar con Danilo por qué difiere de lo que dijo antes.
 */
export type EquisuizaVehicleInfoResponse = {
  data: {
    placa: string;
    /** Nombre de color de Equisuiza (ej. "PLOMO") — no siempre coincide 1:1 con los 18 colores ANT, VehicleColorPicker ya resuelve el más cercano. */
    color?: string;
    /** String, no number (ej. "2020") — la respuesta real lo trae así. */
    anio?: string;
    /** String con decimales — ver nota arriba: NO usar como referencia de tolerancia (eso es `preciopromedio`). Se mantiene tipado solo por si se necesita más adelante. */
    precioventa?: string;
    /** String con decimales (ej. "51120.0000") — referencia real de Equisuiza para "Valor comercial sugerido" y la tolerancia ±15% (ver nota arriba). */
    preciopromedio?: string;
    marca: string;
    modelo: string;
    cod_marca: string;
    cod_modelo: string;
    /** Catálogo de tipo de carrocería de Equisuiza (ANT) para ESTE vehículo puntual — se usa para detectar pesados/motos, ver EQUISUIZA_VEHICLE_TYPE_CODE. Viene como string o como number según el vehículo (visto en vivo), `parseVehicleInfoResponse` normaliza. */
    cod_tipo: string | number;
    /** Submodelo — confirmado 2026-12-11 (Danilo): esto es lo que va en `CodModeloBase` de "f) Cálculo de Tasa", NO `cod_modelo` (que es un catálogo distinto, no usado hoy). */
    cod_submodelo?: string;
    [key: string]: unknown;
  } | null;
  codigo: number;
  mensaje: string;
};

// e) Analizar Riesgo (Antifraude/FRISS) — POST ObtenerScore. Única request+response confirmada
// (campo a campo) contra "Documentación API Antifraude.xlsx".
export type EquisuizaRiskRequest = {
  tipo_endoso: "COTIZACION" | "EMISION" | "RENOVACION";
  ramo: "TODO RIESGO DE VEHICULOS";
  app_user: string;
  negocio: "INDIVIDUAL" | "CORPORATIVO";
  tipo_persona: "Natural" | "Juridica";
  canal: string;
  tipo_agente: "TRUE" | "FALSE";
  nombre_agente: string;
  ciudad_agente: string;
  cod_tipo_agente: string;
  cod_agente: string;
  aseg_nombres: string;
  aseg_apellidos: string;
  aseg_genero: "Masculino" | "Femenino" | "";
  aseg_identificacion: string;
  aseg_tipo_dentificacion: "ci" | "ruc" | "pasaporte" | "";
  aseg_estado_civil: "SOLTERO" | "CASADO" | "DIVORCIADO" | "UNION LIBRE" | "VIUDO" | "";
  aseg_fecha_nac: string;
  aseg_direccion: string;
  aseg_ciudad: string;
  aseg_nacionalidad: string;
  aseg_telefono: string;
  aseg_celular: string;
  aseg_email: string;
  aseg_cta_ban: string;
  aseg_titular_cta_ban: string;
  aseg_tipo_cta_ban: string;
  aseg_compania: string;
  aseg_ruc_compania: string;
  vh_tipo: string;
  vh_marca: string;
  vh_modelo: string;
  vh_anio_fab: string;
  vh_cilindraje: string;
  vh_chasis: string;
  vh_placa: string;
  vh_inspeccion: "TRUE" | "FALSE";
  num_cotizacion: string;
  num_poliza: string;
  num_endoso: string;
  id_pv: string;
  fecha_emision: string;
  fecha_fin_vigencia: string;
  fecha_ini_vigencia: string;
  fecha_fin_vigencia_ren: string;
  nombre_producto: string;
  tipo_uso: "PRIVADO" | "COMERCIAL";
  pol_estado: "SOLICITUD" | "COTIZACION" | "ACTIVO" | "INACTIVO" | "SUSPENDIDO" | "CADUCADO";
  coberturas: string;
  suma_asegurada: string;
  prima: string;
  conducto_pago: string;
  plan_pago: string;
};

/** Confirmado contra la hoja "Cotizacion" del Excel de Antifraude — único response documentado. */
export type EquisuizaRiskResponse = {
  puntaje: string;
  codigoAlerta: string;
  descripcion: "VERDE" | "NARANJA" | "ROJO" | string;
  indicador: {
    descripcionArgumentation: string;
    argumentationId: string;
    id: string;
    name: string;
    value: string;
  } | null;
  logs: string;
  alertas: string;
  /** Confirmación de que la LLAMADA se procesó bien ("Proceso exitoso") — NO es el veredicto del riesgo, eso es `descripcion`. No usar como mensaje al agente. */
  mensaje: string;
  codigo: number;
  /** Explicación real para el agente cuando `descripcion` no es VERDE (confirmado 2026-12-11, cliente real con `descripcion: "ROJO"`): "Gracias por cotizar con nosotros. Al momento su solicitud está siendo revisada, por favor comunicarse con su ejecutivo comercial." */
  str_retorno?: string;
};

// f) Cálculo de Tasa — POST tasa-comercial
export type EquisuizaRateRequest = {
  Token: "ventas_en_linea";
  ValorAsegurado: number;
  Extras: number;
  TipoNegocio: "I";
  CodMarca: string;
  CodModeloBase: string;
  CodTipoVehiculo: string;
  AnioVehiculo: number;
  CodSucursal: number;
  AjusteIBNR: number;
  MetodoCalculo: number;
  Edad: number;
  CodSexo: "M" | "F";
  CodEstadoCivil: number;
  HijosMayores18: boolean;
  ValorSugerido: number;
  ValorAsistencia: number;
  CanalVirtual: boolean;
};

// g) Cotización final — POST primas
export type EquisuizaFinalPremiumRequest = {
  Token: "ventas_en_linea";
  CodTarifa: number;
  CodTipoProducto: number;
  CodSucursal: number;
  Ramo: number;
  Zona: number;
  ValorSugerido: number;
  ValorAccesorios: number;
  Validez: number;
  TipoValidez: number;
  TipoDescuento: number;
  ValorDescuento: number;
  Tasa: number;
};

/** Cada paso de la cadena, para auditoría/depuración (ver raw_response en quote_options). */
export type EquisuizaRawTrace = {
  clientInfo?: unknown;
  blacklist?: unknown;
  activePolicy?: unknown;
  vehicleInfo?: unknown;
  risk?: EquisuizaRiskResponse;
  rate?: unknown;
  finalPremium?: unknown;
};

export type EquisuizaQuoteResult =
  | { status: "NOT_CONFIGURED" }
  | { status: "INELIGIBLE"; reason: string }
  | { status: "BLACKLISTED"; raw: EquisuizaRawTrace }
  | { status: "RISK_BLOCKED"; semaphore: "NARANJA" | "ROJO"; message: string; raw: EquisuizaRawTrace }
  | { status: "ERROR"; step: string; message: string; raw: EquisuizaRawTrace }
  /** Prima mínima de Equisuiza (USD 400, ver MIN_PREMIUM_CENTS) — solo se sabe después de calcular. */
  | { status: "BELOW_MINIMUM_PREMIUM"; totalPremiumCents: number; raw: EquisuizaRawTrace }
  | {
      status: "QUOTED";
      netPremiumCents: number;
      totalPremiumCents: number;
      ratePercent: number;
      raw: EquisuizaRawTrace;
    };
