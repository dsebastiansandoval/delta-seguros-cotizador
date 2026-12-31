import { describe, expect, it } from "vitest";
import {
  averageScores,
  bonusFactorPercentForScore,
  bonusGrossCents,
  bonusMaxCents,
  consolidateSurveyNote,
  leadsNoteForValidSales,
  pointsForIndicator,
  sumPoints,
} from "./kpi-calculation.service";

describe("pointsForIndicator", () => {
  it("calcula peso × nota / 10 sin redondear", () => {
    expect(pointsForIndicator(30, 9)).toBe(27);
    expect(pointsForIndicator(25, 8)).toBe(20);
    expect(pointsForIndicator(15, 9)).toBe(13.5);
  });
});

describe("sumPoints", () => {
  it("suma los puntos de todos los indicadores", () => {
    expect(sumPoints([27, 20, 16, 13.5, 8])).toBe(84.5);
  });
});

describe("bonusFactorPercentForScore — escala sin interpolar (§5)", () => {
  it("S < 70 → 0%", () => {
    expect(bonusFactorPercentForScore(69.99)).toBe(0);
    expect(bonusFactorPercentForScore(0)).toBe(0);
  });
  it("70 ≤ S < 80 → 30%", () => {
    expect(bonusFactorPercentForScore(70)).toBe(30);
    expect(bonusFactorPercentForScore(79.99)).toBe(30);
  });
  it("80 ≤ S < 90 → 60%", () => {
    expect(bonusFactorPercentForScore(80)).toBe(60);
    expect(bonusFactorPercentForScore(89.99)).toBe(60);
  });
  it("90 ≤ S < 95 → 80%", () => {
    expect(bonusFactorPercentForScore(90)).toBe(80);
    expect(bonusFactorPercentForScore(94.99)).toBe(80);
  });
  it("95 ≤ S ≤ 100 → 100%", () => {
    expect(bonusFactorPercentForScore(95)).toBe(100);
    expect(bonusFactorPercentForScore(100)).toBe(100);
  });
});

describe("leadsNoteForValidSales (J-03) — puntos J-03 = 20 × nota/10, ejemplos del documento: 0→0, 1→2.5, 4→10, 7→17.5, 8+→20", () => {
  it("0 ventas → 0 puntos", () => {
    expect(pointsForIndicator(20, leadsNoteForValidSales(0))).toBe(0);
  });
  it("1 venta → 2.5 puntos", () => {
    expect(pointsForIndicator(20, leadsNoteForValidSales(1))).toBe(2.5);
  });
  it("4 ventas → 10 puntos", () => {
    expect(pointsForIndicator(20, leadsNoteForValidSales(4))).toBe(10);
  });
  it("7 ventas → 17.5 puntos", () => {
    expect(pointsForIndicator(20, leadsNoteForValidSales(7))).toBeCloseTo(17.5);
  });
  it("8 o más ventas → tope 20 puntos (nota tope 10)", () => {
    expect(leadsNoteForValidSales(8)).toBe(10);
    expect(leadsNoteForValidSales(12)).toBe(10);
    expect(pointsForIndicator(20, leadsNoteForValidSales(8))).toBe(20);
  });
});

describe("averageScores (Fase 2, §3 — promedio por freelance excluyendo No aplica)", () => {
  it("promedia las notas numéricas", () => {
    expect(averageScores([8, 9, 7])).toBeCloseTo(8);
  });
  it("sin notas (todo No aplica) → null, nunca 0", () => {
    expect(averageScores([])).toBeNull();
  });
});

describe("consolidateSurveyNote (Fase 2, §3 — promedio de los promedios por freelance)", () => {
  it("promedia los promedios de cada freelance que respondió", () => {
    // Freelance A promedió 8, freelance B promedió 6 → nota del bloque = 7.
    expect(consolidateSurveyNote([8, 6])).toBe(7);
  });
  it("ignora freelances sin nota (no invitados o sin respuesta) pero sí cuenta sustituciones", () => {
    // B nunca respondió (null); C fue sustituido por Diego con nota 9.
    expect(consolidateSurveyNote([8, null, 9])).toBe(8.5);
  });
  it("nadie con nota numérica (todo No aplica / sin responder / sin sustituir) → null, el indicador queda pendiente", () => {
    expect(consolidateSurveyNote([null, null])).toBeNull();
    expect(consolidateSurveyNote([])).toBeNull();
  });
});

describe("ejemplo de verificación del documento — Fernando, sueldo $500, tasa 17%", () => {
  it("S=84.5 → F=60% → bono máximo $85 → bono bruto $51", () => {
    const points = [
      pointsForIndicator(30, 9), // gerencia
      pointsForIndicator(25, 8), // siniestros
      pointsForIndicator(20, 8), // freelance (encuesta)
      pointsForIndicator(15, 9), // equipo
      pointsForIndicator(10, 8), // cotizaciones
    ];
    const s = sumPoints(points);
    expect(s).toBe(84.5);

    const f = bonusFactorPercentForScore(s);
    expect(f).toBe(60);

    const maxCents = bonusMaxCents(500_00, 17);
    expect(maxCents).toBe(85_00);

    const grossCents = bonusGrossCents(maxCents, f);
    expect(grossCents).toBe(51_00);
  });
});
