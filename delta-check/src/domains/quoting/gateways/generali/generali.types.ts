import type { VehicleType } from "@/domains/catalog/vehicle-types";

/**
 * Tipos de la integración con Generali Ecuador — Autos, "API - Tarificador"
 * (sandbox DEV, dic-2026). Fuente: "DTI-Documentación API - Tarificador.pdf"
 * y la colección "Tarificador Sandbox" de Postman que Generali (Pamela
 * Caviedes) envió a Diego Viera el 2-dic-2026.
 *
 * Son solo 2 llamadas: `POST /auth` (correo + clave → JWT de Cognito, se usa
 * el `idToken`) y `POST /api/v1/tarificador` (datos de póliza, vehículo,
 * asegurado y bróker → tasa y prima). Los nombres de campo del REQUEST vienen
 * de la tabla de parámetros del PDF; el RESPONSE solo viene como plantilla
 * vacía (sin respuesta real guardada en el Postman), así que su parseo es
 * defensivo — ver notas "SIN CONFIRMAR" abajo y en generali-quote.adapter.ts.
 *
 * Alcance de esta primera pasada: solo tarificar (`grabaCotizacion: false`,
 * nunca graba cotización en el sistema de emisión "seo" de Generali), igual
 * que AIG/Equisuiza: por ahora solo cotizar/comparar precio.
 */

/** Lo que ya tenemos en nuestra propia BD (clients/vehicles) — entrada a todo el flujo. */
export type GeneraliQuoteRequest = {
  client: {
    documentType: "CEDULA" | "RUC" | "PASAPORTE";
    documentNumber: string;
    personType: "NATURAL" | "JURIDICA";
  };
  vehicle: {
    plate: string;
    brand: string;
    model: string;
    year: number;
    /** Carrocería real; si falta, se cae a `bodyType` (LIVIANO/PICKUP) — ver generali-request-builder.ts. */
    vehicleType: VehicleType | null;
    bodyType: string | null;
    color: string | null;
    province: string | null; // nombre tal como lo guarda vehicles.province ("Pichincha", "Guayas"...)
  };
  insuredValueCents: number;
  coverageType: "TODO_RIESGO" | "SOLO_PERDIDA_TOTAL";
};

// --- POST /auth ---
export type GeneraliAuthRequest = { email: string; password: string };

// --- POST /api/v1/tarificador ---
export type GeneraliTarificadorRequest = {
  datosPoliza: {
    /** Zona de emisión: Q = Quito, G = Guayaquil, V = Cuenca. */
    zona: GeneraliZona;
    /** Código de producto — "enviar por default 89" (PDF). */
    producto: string;
    /** Código de usuario en el sistema seo — solo si `grabaCotizacion` es true. */
    usuario: string;
    /**
     * false = solo tarifica (lo único que usamos); true = tarifica y graba.
     * El PDF lo documenta como `bool`, pero el ejemplo real de la colección
     * "Tarificador Sandbox" (Postman, Generali/Pamela Caviedes) lo manda
     * como STRING `"false"`, no un booleano JSON — se sigue el ejemplo real
     * en vez de la tabla del PDF.
     */
    grabaCotizacion: "false" | "true";
  };
  datosVehiculo: {
    /** Placa, o "S/P" si no tiene. */
    placa: string;
    /** "Valor referencial del vehículo" (number según el PDF). */
    valor: number;
    des_marca: string;
    des_modelo: string;
    anio: number;
    color: string;
    /** 002 AUTO · 003 CAMIONETA · 018 FURGONETA · 015 JEEP. */
    clase: GeneraliClase;
  };
  datosAsegurado: {
    /** Solo "C" (cédula) documentado. */
    identificacionTipo: "C";
    identificacion: string;
  };
  datosBroker: {
    /** "Código interno de bróker, confirmar con comercial el código a enviar" (PDF). */
    codigo: string;
  };
};

export type GeneraliZona = "Q" | "G" | "V";
export type GeneraliClase = "002" | "003" | "018" | "015";

/**
 * Respuesta del tarificador — plantilla del PDF, SIN CONFIRMAR contra una
 * respuesta real: no se sabe todavía si `prima` es neta o total, ni qué
 * valores trae `tipo` (¿un resultado por cobertura/plan, o uno solo?).
 */
export type GeneraliTarificadorResult = {
  placa: string;
  tasa: number;
  prima: number;
  tipo: string;
  valorAsegurado: number;
  nombreAsegurado: string;
  marca: string;
  modelo: string;
  anioModelo: number;
};

export type GeneraliTarificadorResponse = {
  data: {
    message: string;
    cotizacion: unknown;
    result: GeneraliTarificadorResult[];
  };
};

export type GeneraliRawTrace = {
  tarificador?: unknown;
};

export type GeneraliQuoteResult =
  | { status: "NOT_CONFIGURED" }
  | { status: "INELIGIBLE"; reason: string }
  | { status: "ERROR"; step: "auth" | "tarificador"; message: string; raw?: GeneraliRawTrace }
  | {
      status: "QUOTED";
      /** Prima del resultado elegido, en centavos — tratada como NETA (sin confirmar, ver adapter). */
      netPremiumCents: number;
      ratePercent: number;
      tipo: string;
      raw: GeneraliRawTrace;
    };
