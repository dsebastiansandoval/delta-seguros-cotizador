import { NextResponse } from "next/server";
import { env } from "./env";

/**
 * Vercel manda `Authorization: Bearer ${CRON_SECRET}` solo en los disparos
 * reales de un cron configurado (`vercel.json`) — cualquier otro request a
 * `/api/cron/*` (manual, curioso, bot) debe rebotar acá. Sin `CRON_SECRET`
 * configurado, el cron nunca corre (401), no se abre sin querer.
 */
export function requireCronSecret(request: Request): NextResponse | null {
  if (!env.CRON_SECRET) return NextResponse.json({ error: "CRON_SECRET no configurado" }, { status: 401 });
  if (request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  return null;
}
