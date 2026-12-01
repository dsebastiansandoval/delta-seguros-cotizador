import { NextResponse } from "next/server";
import { eq, and, inArray } from "drizzle-orm";
import { db } from "@/db";
import { healthPlanCoverages, insurers } from "@/db/schema/catalog";

/**
 * Temporal — corrige en producción el mismo error de captura del Excel
 * que ya se corrigió en el extractor (reference-data/extract_salud_from_excel.py,
 * commit "fix: deducible Hospitalario de SALUDSA..."): 14 celdas de SALUDSA
 * tenían 0.001 (Excel: "1E-3") en vez del valor real. Esto solo corrige las
 * filas ya sembradas en la base de producción — no reemplaza ningún otro
 * código de la app. Se borra apenas se use.
 */
const OPS_TOKEN = "f3b8c1a7d2e94560b6c8d1a2e3f4b5c6d7e8f9a0b1c2d3e4";

const AMBULATORIO_FIX: Record<string, string> = {
  PRACTICO_30K_3_CON_MATERNIDAD: "90",
  PRACTICO_30K_3_SIN_MATERNIDAD: "90",
  IDEAL_45K_4_CON_MATERNIDAD: "100",
  IDEAL_45K_4_SIN_MATERNIDAD: "100",
  ELITE_100K_5_CON_MATERNIDAD: "120",
  ELITE_100K_5_SIN_MATERNIDAD: "120",
  PRIVILEGIO_1M_7_CON_MATERNIDAD: "200",
  PRIVILEGIO_1M_7_SIN_MATERNIDAD: "200",
};

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  if (token !== OPS_TOKEN) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const [saludsa] = await db.select().from(insurers).where(eq(insurers.code, "SALUDSA"));
  if (!saludsa) return NextResponse.json({ error: "SALUDSA no encontrada" }, { status: 500 });

  const hospitalarioResult = await db
    .update(healthPlanCoverages)
    .set({ sublimite: "No aplica" })
    .where(
      and(
        eq(healthPlanCoverages.insurerId, saludsa.id),
        eq(healthPlanCoverages.label, "Deducible anual por persona (Hospitalario)"),
        eq(healthPlanCoverages.sublimite, "1E-3"),
      ),
    )
    .returning({ planCode: healthPlanCoverages.planCode });

  const ambulatorioResults: Array<{ planCode: string; sublimite: string | null }> = [];
  for (const [planCode, value] of Object.entries(AMBULATORIO_FIX)) {
    const rows = await db
      .update(healthPlanCoverages)
      .set({ sublimite: value })
      .where(
        and(
          eq(healthPlanCoverages.insurerId, saludsa.id),
          eq(healthPlanCoverages.label, "Deducible anual por persona (Ambulatorio)"),
          eq(healthPlanCoverages.planCode, planCode),
          eq(healthPlanCoverages.sublimite, "1E-3"),
        ),
      )
      .returning({ planCode: healthPlanCoverages.planCode, sublimite: healthPlanCoverages.sublimite });
    ambulatorioResults.push(...rows);
  }

  const verify = await db
    .select({ planCode: healthPlanCoverages.planCode, label: healthPlanCoverages.label, sublimite: healthPlanCoverages.sublimite })
    .from(healthPlanCoverages)
    .where(
      and(
        eq(healthPlanCoverages.insurerId, saludsa.id),
        inArray(healthPlanCoverages.label, ["Deducible anual por persona (Hospitalario)", "Deducible anual por persona (Ambulatorio)"]),
      ),
    );

  return NextResponse.json({
    hospitalarioCorregidas: hospitalarioResult.length,
    ambulatorioCorregidas: ambulatorioResults.length,
    estadoFinal: verify,
  });
}
