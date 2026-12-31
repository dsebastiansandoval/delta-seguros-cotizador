import { applyPercent } from "@/domains/shared/money";

/**
 * Motor de cálculo de KPIs y remuneración variable (Fase 1). Puro — sin
 * acceso a base de datos — ver KPIS-REMUNERACION-VARIABLE.md §5 (Motor de
 * cálculo) por la especificación completa (Diego Viera, Beta 1.0).
 */

/** Puntos de un indicador = peso (0–100) × nota (0–10) / 10. Sin redondeo intermedio. */
export function pointsForIndicator(weight: number, note: number): number {
  return (weight * note) / 10;
}

/** S = suma de los puntos de todos los indicadores activos del colaborador. */
export function sumPoints(points: number[]): number {
  return points.reduce((sum, p) => sum + p, 0);
}

/**
 * Escala de bonificación común a los 4 colaboradores, sin interpolar
 * (§5): S<70→0%, 70≤S<80→30%, 80≤S<90→60%, 90≤S<95→80%, 95≤S≤100→100%.
 */
export function bonusFactorPercentForScore(s: number): number {
  if (s >= 95) return 100;
  if (s >= 90) return 80;
  if (s >= 80) return 60;
  if (s >= 70) return 30;
  return 0;
}

/** Nota de leads de Jorge (J-03): 8 ventas válidas = 10, proporcional desde la primera, tope 10. */
export function leadsNoteForValidSales(validSales: number): number {
  return Math.min(10, (10 * validSales) / 8);
}

/** bono_máximo = sueldo_fijo_mensual × tasa_individual. */
export function bonusMaxCents(fixedSalaryCents: number, bonusRatePercent: number): number {
  return applyPercent(fixedSalaryCents, bonusRatePercent);
}

/** bono_bruto_ganado = bono_máximo × F. */
export function bonusGrossCents(bonusMaxCentsValue: number, bonusFactorPercent: number): number {
  return applyPercent(bonusMaxCentsValue, bonusFactorPercent);
}

/** Promedio de una lista de notas (1-10) excluyendo "No aplica" — `null` si no quedó ninguna numérica (§3, Fase 2). */
export function averageScores(scores: number[]): number | null {
  if (scores.length === 0) return null;
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

/**
 * Nota consolidada del indicador SURVEY de un colaborador (§3, Fase 2):
 * promedio de cada freelance que respondió (o fue sustituido), luego
 * promedio de esos promedios. `null` si ningún freelance tiene nota
 * numérica — el indicador queda pendiente, igual que una nota manual
 * faltante (nunca 0 ni 10 automático).
 */
export function consolidateSurveyNote(freelanceAverages: (number | null)[]): number | null {
  const numeric = freelanceAverages.filter((n): n is number => n != null);
  return averageScores(numeric);
}
