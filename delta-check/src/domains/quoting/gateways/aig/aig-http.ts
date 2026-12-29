import { env } from "@/lib/env";
import type { AigTokenResponse } from "./aig.types";

const TIMEOUT_MS = 10_000;

/**
 * Cliente HTTP mínimo contra el middleware de AIG — mismo patrón de timeout
 * que `callEquisuiza`, pero con los headers propios de AIG documentados en
 * el Manual de Usuario §2.3 ("Headers Obligatorios para Endpoints
 * Protegidos"): `Authorization: Bearer <jwt>`, `x-emp-codigo`,
 * `x-plataforma`. Se envían en toda llamada (incluidos los catálogos): el
 * Postman no marca cuáles catálogos son públicos, así que mandarlos de más
 * es inofensivo y evita adivinar cuáles sí los exigen.
 */
export async function callAig(
  path: string,
  options: { method: "GET" | "POST"; body?: unknown; query?: Record<string, string>; token?: string },
): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  const url = new URL(`${env.AIG_BASE_URL}/frontend/web/index.php`);
  url.searchParams.set("r", path);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: options.method,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-emp-codigo": env.AIG_EMPRESA,
        "x-plataforma": "WEB",
        ...(env.AIG_PROXY_SECRET ? { "X-Proxy-Secret": env.AIG_PROXY_SECRET } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.method === "POST" ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    const data = text ? safeJsonParse(text) : null;

    if (!res.ok) return { ok: false, message: `AIG respondió ${res.status} en r=${path}` };
    return { ok: true, data };
  } catch (err) {
    const message =
      err instanceof Error && err.name === "AbortError" ? `AIG no respondió a tiempo (r=${path})` : `No se pudo contactar a AIG (r=${path})`;
    return { ok: false, message };
  } finally {
    clearTimeout(timeout);
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Genera un token nuevo por cada cotización (sin caché entre invocaciones) —
 * más simple y evita bugs de token vencido en funciones serverless de vida
 * corta; `generar-token-por-correo` no depende de un secreto nuestro, solo
 * del correo que AIG ya autorizó de su lado (`AIG_CORREO_USUARIO`).
 */
export async function generateAigToken(): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  const result = await callAig("ws-broker/generar-token-por-correo", {
    method: "GET",
    query: { correoUsuario: env.AIG_CORREO_USUARIO ?? "" },
  });
  if (!result.ok) return result;

  const data = result.data as Partial<AigTokenResponse> | null;
  if (!data || typeof data.token !== "string" || data.error) {
    return { ok: false, message: "AIG no devolvió un token válido" };
  }
  return { ok: true, token: data.token };
}
