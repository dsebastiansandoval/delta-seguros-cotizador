import { env } from "@/lib/env";
import type { AtlantidaTokenResponse } from "./atlantida.types";

/**
 * Sin datos de latencia todavía — se arranca con el mismo margen que
 * Equisuiza/Generali (20s) y un reintento ante timeout.
 */
const TIMEOUT_MS = 20_000;

type CallResult = { ok: true; data: unknown } | { ok: false; message: string; timedOut: boolean };

async function callOnce(url: string, init: RequestInit): Promise<CallResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    const text = await res.text();
    const data = text ? safeJsonParse(text) : null;

    if (!res.ok) return { ok: false, message: `Atlántida respondió ${res.status} en ${url}`, timedOut: false };
    return { ok: true, data };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    const message = timedOut ? `Atlántida no respondió a tiempo (${url})` : `No se pudo contactar a Atlántida (${url})`;
    return { ok: false, message, timedOut };
  } finally {
    clearTimeout(timeout);
  }
}

/** Un reintento ante timeout, nunca ante un error real HTTP/negocio — mismo criterio que callEquisuiza/callGenerali. */
async function callWithRetry(url: string, init: RequestInit): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  const first = await callOnce(url, init);
  if (first.ok || !first.timedOut) return first;
  return callOnce(url, init);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Token nuevo por cada "Obtener planes" (sin caché entre invocaciones) —
 * mismo criterio que AIG/Generali: más simple y sin bugs de token vencido en
 * funciones serverless de vida corta (el access_token de Cognito dura 1 hora,
 * `expires_in: 3600`, según el ejemplo del PDF).
 *
 * El PDF documenta client_id/client_secret como campos del body
 * x-www-form-urlencoded (no un header Authorization Basic) — si Cognito los
 * rechaza así, probar con Authorization: Basic base64(client_id:client_secret).
 */
export async function generateAtlantidaToken(): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  const body = new URLSearchParams({
    client_id: env.ATLANTIDA_CLIENT_ID ?? "",
    client_secret: env.ATLANTIDA_CLIENT_SECRET ?? "",
    grant_type: "client_credentials",
  });

  const result = await callWithRetry(env.ATLANTIDA_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });
  if (!result.ok) return result;

  const data = result.data as Partial<AtlantidaTokenResponse> | null;
  const token = data && typeof data.access_token === "string" ? data.access_token : null;
  if (!token) return { ok: false, message: "Atlántida no devolvió un access_token reconocible en /oauth2/token" };
  return { ok: true, token };
}

export async function callAtlantidaAutoQuote(
  body: unknown,
  token: string,
): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  return callWithRetry(env.ATLANTIDA_BASE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}
