/**
 * Catálogos fijos de AIG — valores confirmados contra respuestas reales de
 * sus endpoints GET (Postman "AIG EC - WEB SERVICES AUTO" + Manual de
 * Usuario WebServices v1.1, Libelulasoft/AIG Metropolitana, nov-2026), no
 * inventados. Se hardcodean acá (en vez de llamarlos en cada cotización)
 * porque son catálogos nacionales estables — igual criterio que
 * `PROVINCE_BY_CODE` en cedula.validator.ts. Marca/modelo NO están acá:
 * esos sí cambian seguido y se resuelven en vivo (ver aig-catalog-client.ts).
 *
 * Importante: los códigos de provincia de AIG (`provCodigoCore`) NO son los
 * mismos que el prefijo de cédula que ya usamos en `cedula.validator.ts`
 * (AIG inserta GALAPAGOS como código 9, corriendo todo lo que viene
 * después) — por eso el mapeo es por nombre, no por reutilizar el código.
 */

/** Nombre tal como lo guarda `vehicles.province` (ver cedula.validator.ts) → provCodigoCore de AIG. */
export const AIG_PROVINCE_CODE: Record<string, number> = {
  Azuay: 1,
  Bolívar: 2,
  Cañar: 3,
  Carchi: 4,
  Cotopaxi: 5,
  Chimborazo: 6,
  "El Oro": 7,
  Esmeraldas: 8,
  Galápagos: 9,
  Guayas: 10,
  Imbabura: 11,
  Loja: 12,
  "Los Ríos": 13,
  Manabí: 14,
  "Morona Santiago": 15,
  Napo: 16,
  Orellana: 17,
  Pastaza: 18,
  Pichincha: 19,
  Sucumbíos: 20,
  Tungurahua: 21,
  "Zamora Chinchipe": 22,
  "Santo Domingo de los Tsáchilas": 24,
  "Santa Elena": 25,
};

/** `maritalStatusEnum` → { ecivCodigoCore, ecivNombre } (catálogo real eciviles/listarestadosciviles-aig). */
export const AIG_MARITAL_STATUS: Record<string, { code: number; label: string }> = {
  SOLTERO: { code: 1, label: "SOLTERO" },
  CASADO: { code: 2, label: "CASADO" },
  UNION_DE_HECHO: { code: 3, label: "UNION LIBRE" },
  DIVORCIADO: { code: 4, label: "DIVORCIADO" },
  VIUDO: { code: 5, label: "VIUDO" },
};

/** `genderEnum` → genCodigoCore (catálogo real site/listar-generos). */
export const AIG_GENDER_CODE: Record<string, string> = {
  MASCULINO: "1",
  FEMENINO: "2",
};

/** `documentTypeEnum` → tipoDocumento (1 Cédula, 2 RUC, 3 Pasaporte). */
export const AIG_DOCUMENT_TYPE_CODE: Record<string, number> = {
  CEDULA: 1,
  RUC: 2,
  PASAPORTE: 3,
};

/** colNombre → colCodigoCore (catálogo real site/listar-colores-aig, 40 colores). */
export const AIG_COLOR_CODE: Record<string, number> = {
  AMARILLO: 1,
  ANARANJADO: 41,
  ARENA: 29,
  AZUL: 2,
  BEIGE: 3,
  BLANCO: 4,
  BRONCE: 20,
  CAFÉ: 5,
  CELESTE: 6,
  CHAMPAGNE: 21,
  COBRE: 33,
  CREMA: 7,
  DORADO: 22,
  FUCSIA: 8,
  GRIS: 9,
  HABANO: 23,
  ILUSION: 30,
  KHAKI: 37,
  LILA: 10,
  MADERA: 35,
  MARRON: 24,
  MORADO: 11,
  MOSTAZA: 32,
  NARANJA: 12,
  NEGRO: 13,
  PERLA: 39,
  PLATA: 14,
  PLATEADO: 15,
  PLOMO: 16,
  ROBLE: 31,
  ROJO: 17,
  ROSADO: 28,
  RUBI: 40,
  STRATO: 25,
  TOMATE: 38,
  TURQUEZA: 27,
  UVA: 36,
  VERDE: 18,
  VINO: 19,
  VIOLETA: 26,
};

/** Empresa/sucursal fijas de la cuenta de pruebas — Quito es la sucursal 001 (catálogo real sucursales/listar-sucursalesaig). */
export const AIG_DEFAULT_BRANCH = { code: "001", name: "QUITO" } as const;

/** Límite real de valor asegurado para AIG Auto (catálogo de colores trae `limiteAvaluo`: min 5.000 / max 100.000). */
export const AIG_INSURED_VALUE_LIMITS = { minCents: 500_000, maxCents: 10_000_000 } as const;
