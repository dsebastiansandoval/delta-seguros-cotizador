import { createHash, randomBytes } from "node:crypto";

/**
 * Token de un solo uso para links sin sesión (crear/recuperar clave,
 * encuesta de freelance) — el valor real nunca se persiste, solo su hash.
 * Promovido desde `password.service.ts` para no duplicar la lógica en la
 * encuesta de KPIs (Fase 2).
 */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}
