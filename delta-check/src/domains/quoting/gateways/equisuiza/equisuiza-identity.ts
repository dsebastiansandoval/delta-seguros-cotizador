/**
 * Identidad de Delta Seguros ante Equisuiza — valores fijos del contrato,
 * no secretos (van en el cuerpo de cada request, no en un header). Fuente:
 * correo de Danilo/Paola (nov-2026), tabla de configuración:
 *
 *   tipo_agente | Código_tipo_agente | nombre_agente                                        | Codigo_agente
 *   PRODUCTOR   | 2                  | DELTASEGUROS AGENCIA ASESORA PRODUCTORA DE SEGUROS... | 1571
 *
 * `COMMERCIAL_EXEC` es el responsable comercial de SESA asignado a esta
 * cuenta (campo `sEjComercial`, "FIJO EL NOMBRE DEL RESPONSABLE COMERCIAL
 * DE SESA" según el Postman) — "NATHALY LUNA" coincide con "Nati", una de
 * las 3 personas de Equisuiza en la reunión de validación (Danilo, Nati,
 * Pablo). Confirmar con Danilo antes de producción si no es la persona
 * correcta.
 */
export const EQUISUIZA_IDENTITY = {
  brokerName: "DELTASEGUROS AGENCIA ASESORA PRODUCTORA DE SEGUROS CIA. LTDA",
  agentTypeCode: "2", // PRODUCTOR
  agentCode: "1571",
  commercialExecName: "NATHALY LUNA",
  commercialExecEmail: "nluna@equisuiza.com",
  /** "WEB CORREDORES" — único canal válido según la hoja de Antifraude ("CANAL UNICO"). */
  channel: "WEB CORREDORES",
} as const;
