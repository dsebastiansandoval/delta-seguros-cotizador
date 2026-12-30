const INSURER_DISPLAY_NAMES: Record<string, string> = {
  AIG: "AIG",
  SESA: "Equisuiza",
  GENERALI: "Generali",
  ATLANTIDA: "Atlántida",
};

/**
 * Mensaje que ve el agente para el resultado de una aseguradora. Las fallas
 * técnicas (`status: "ERROR"` — timeout, red caída, respuesta inesperada)
 * nunca muestran el detalle crudo: ese detalle sigue viajando intacto a
 * `audit()` vía el `message` original, solo se oculta en la UI. El resto de
 * estados (INELIGIBLE, NOT_CONFIGURED, etc.) ya traen un mensaje de negocio
 * pensado para el agente y se muestran tal cual.
 */
export function agentFacingMessage(insurerCode: string, status: string, message: string | undefined): string {
  if (status === "ERROR") {
    const name = INSURER_DISPLAY_NAMES[insurerCode] ?? insurerCode;
    return `API ${name} no responde, intente más tarde.`;
  }
  return message ?? status;
}
