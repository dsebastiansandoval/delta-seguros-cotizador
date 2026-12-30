/**
 * Tipos de la integración con Atlántida Seguros — Autos, "WS Cotizador"
 * (ambiente no productivo, dic-2026, Lorena). Fuente:
 * "ATLANTIDASG - API RESTful - WSCotización - IDDV4.0.pdf" y la colección
 * Postman "WS COTIZADOR NONPROD-DELTASEGUROS" que Lorena envió el 30-dic-2026.
 *
 * Dos llamadas: `POST /oauth2/token` (client_id + client_secret →
 * access_token de Cognito, client_credentials) y
 * `POST /general-services-hdi/autoQuoteLT` (datos de cliente/vehículo/bróker
 * → un array con una fila por plan cotizado, BASICO/MEDIO/FULL, cada una con
 * su desglose de coberturas).
 *
 * El PDF trae varios apéndices con los catálogos completos de enums (tipo de
 * cliente, estado civil, género, tipo de vehículo) en páginas que llegaron
 * dañadas/en blanco en el archivo que compartió Lorena — no se pudieron leer.
 * Por eso esta primera pasada solo cubre lo que los 2 ejemplos reales del
 * Postman confirman: cédula ("C"), vehículo usado por placa
 * (vehicleIdentificationType PLACA — el único flujo que nuestro esquema
 * soporta hoy, `vehicles.plate` es obligatorio y no hay campo RAMV) y los 3
 * planes BASICO/MEDIO/FULL. Vehículos nuevos sin placa (RAMV) quedan fuera de
 * esta primera pasada.
 */

export type AtlantidaQuoteRequest = {
  client: {
    documentType: "CEDULA" | "RUC" | "PASAPORTE";
    documentNumber: string;
    personType: "NATURAL" | "JURIDICA";
  };
  vehicle: {
    plate: string;
  };
  insuredValueCents: number;
  coverageType: "TODO_RIESGO" | "SOLO_PERDIDA_TOTAL";
};

// --- POST /oauth2/token ---
export type AtlantidaTokenResponse = {
  access_token: string;
  expires_in: number;
  token_type: string;
};

// --- POST /general-services-hdi/autoQuoteLT ---
export type AtlantidaPlanType = "BASICO" | "MEDIO" | "FULL";

export type AtlantidaAutoQuoteRequest = {
  customerIdentificationType: "C";
  customerIdentificationNumber: string;
  vehiclePlateNumber: string;
  vehicleAccessoriesPrice: number;
  brokerRuc: string;
  brokerBranch: string;
  brokerPlanType: AtlantidaPlanType[];
  brokerReferentialInsuredPrice: number;
  brokerPlanTypeWithPatrimonialProtection: boolean;
  vehicleIdentificationType: "PLACA";
};

export type AtlantidaCoverageItem = { name: string; value: string; type: string };
export type AtlantidaPlanResult = { planType: AtlantidaPlanType; data: AtlantidaCoverageItem[] };
export type AtlantidaAutoQuoteResponse = AtlantidaPlanResult[];

export type AtlantidaRawTrace = {
  autoQuote?: unknown;
};

export type AtlantidaQuoteResult =
  | { status: "NOT_CONFIGURED" }
  | { status: "INELIGIBLE"; reason: string }
  | { status: "ERROR"; step: "token" | "autoQuote"; message: string; raw?: AtlantidaRawTrace }
  | {
      status: "QUOTED";
      /** `Net_premium_with_commercial_discount` del plan elegido, en centavos — es la prima neta (sin IVA/derechos/contribuciones), igual que el resto de columnas. `Total_premium` ya trae esos impuestos sumados, no se usa. */
      netPremiumCents: number;
      planType: AtlantidaPlanType;
      raw: AtlantidaRawTrace;
    };
