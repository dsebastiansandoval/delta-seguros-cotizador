import { describe, expect, it } from "vitest";
import { dashboardRangePresets, parseDashboardRange, previousEquivalentRange } from "./date-range";

const now = new Date(2026, 11, 25); // 25 dic 2026

describe("parseDashboardRange", () => {
  it("usa el mes calendario en curso si no hay parámetros", () => {
    const range = parseDashboardRange({}, now);
    expect(range.start).toEqual(new Date(2026, 11, 1));
    expect(range.end).toEqual(new Date(2027, 0, 1));
    expect(range.label).toBe("Diciembre 2026");
  });

  it("lee desde/hasta como rango medio-abierto (hasta + 1 día)", () => {
    const range = parseDashboardRange({ desde: "2026-11-01", hasta: "2026-11-30" }, now);
    expect(range.start).toEqual(new Date(2026, 10, 1));
    expect(range.end).toEqual(new Date(2026, 11, 1));
  });

  it("todo=1 ignora desde/hasta y devuelve un rango abierto", () => {
    const range = parseDashboardRange({ todo: "1", desde: "2026-11-01", hasta: "2026-11-30" }, now);
    expect(range.label).toBe("Todo el tiempo");
    expect(range.start.getFullYear()).toBe(2000);
  });

  it("si desde/hasta son inválidos o están invertidos, cae al mes en curso", () => {
    expect(parseDashboardRange({ desde: "no-es-fecha" }, now).label).toBe("Diciembre 2026");
    expect(parseDashboardRange({ desde: "2026-11-30", hasta: "2026-11-01" }, now).label).toBe("Diciembre 2026");
  });
});

describe("previousEquivalentRange", () => {
  it("para un mes calendario exacto, usa el mes calendario anterior (no un corrimiento por días)", () => {
    const december = parseDashboardRange({}, now); // Diciembre 2026, 31 días
    const previous = previousEquivalentRange(december);
    expect(previous.start).toEqual(new Date(2026, 10, 1)); // Noviembre (30 días), no 31 días atrás
    expect(previous.end).toEqual(new Date(2026, 11, 1));
  });

  it("para un rango arbitrario, usa la misma duración inmediatamente antes", () => {
    const range = parseDashboardRange({ desde: "2026-12-10", hasta: "2026-12-19" }, now); // 10 días
    const previous = previousEquivalentRange(range);
    const durationMs = range.end.getTime() - range.start.getTime();
    expect(previous.end).toEqual(range.start);
    expect(range.start.getTime() - previous.start.getTime()).toBe(durationMs);
  });
});

describe("dashboardRangePresets", () => {
  it("expone 5 presets con parámetros ya resueltos", () => {
    const presets = dashboardRangePresets(now);
    expect(presets.map((p) => p.key)).toEqual(["este_mes", "mes_anterior", "ultimos_30", "este_anio", "todo"]);
    expect(presets.find((p) => p.key === "todo")?.params).toEqual({ todo: "1" });
    expect(presets.find((p) => p.key === "mes_anterior")?.params).toEqual({ desde: "2026-11-01", hasta: "2026-11-30" });
  });
});
