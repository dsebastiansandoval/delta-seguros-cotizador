import { env } from "@/lib/env";

/**
 * Generali corre en AWS API Gateway (us-east-1) — sin datos de latencia
 * todavía. Se arranca con el mismo margen que Equisuiza (20s) y un reintento
 * ante timeout, por si hay cold start de Lambda del otro lado.
 */
const TIMEOUT_MS = 20_000;

type CallResult = { ok: true; data: unknown } | { ok: false; message: string; timedOut: boolean };

async function callGeneraliOnce(path: string, body: unknown, token?: string): Promise<CallResult> {
  const url = `${env.GENERALI_BASE_URL}${path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    const data = text ? safeJsonParse(text) : null;

    if (!res.ok) return { ok: false, message: `Generali respondió ${res.status} en ${path}`, timedOut: false };
    return { ok: true, data };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    const message = timedOut ? `Generali no respondió a tiempo (${path})` : `No se pudo contactar a Generali (${path})`;
    return { ok: false, message, timedOut };
  } finally {
    clearTimeout(timeout);
  }
}

/** Un reintento ante timeout, nunca ante un error real HTTP/negocio — mismo criterio que `callEquisuiza`. */
export async function callGenerali(
  path: string,
  body: unknown,
  token?: string,
): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  const first = await callGeneraliOnce(path, body, token);
  if (first.ok || !first.timedOut) return first;
  return callGeneraliOnce(path, body, token);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Saca el `idToken` de la respuesta de `/auth`. El PDF solo dice "se debe
 * utilizar el idToken" (es un JWT de AWS Cognito, `token_use: "id"`), pero no
 * muestra el sobre de la respuesta — SIN CONFIRMAR. Se aceptan las formas
 * habituales de Cognito/API Gateway: `idToken` suelto, dentro de `data`, o
 * `AuthenticationResult.IdToken`. Si no aparece en ninguna, falla y queda
 * registrado el mensaje para ajustarlo con la primera respuesta real.
 */
export function extractIdToken(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const candidates: unknown[] = [
    obj.idToken,
    obj.IdToken,
    (obj.data as Record<string, unknown> | undefined)?.idToken,
    (obj.data as Record<string, unknown> | undefined)?.IdToken,
    (obj.AuthenticationResult as Record<string, unknown> | undefined)?.IdToken,
    ((obj.data as Record<string, unknown> | undefined)?.AuthenticationResult as Record<string, unknown> | undefined)?.IdToken,
  ];
  const token = candidates.find((c): c is string => typeof c === "string" && c.split(".").length === 3);
  return token ?? null;
}

/**
 * Token nuevo por cada "Obtener planes" (sin caché entre invocaciones) —
 * mismo criterio que AIG: más simple y sin bugs de token vencido en funciones
 * serverless de vida corta (el idToken de Cognito dura 1 hora).
 */
export async function generateGeneraliToken(): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  const result = await callGenerali("/auth", {
    email: env.GENERALI_EMAIL ?? "",
    password: env.GENERALI_PASSWORD ?? "",
  });
  if (!result.ok) return result;

  const token = extractIdToken(result.data);
  if (!token) return { ok: false, message: "Generali no devolvió un idToken reconocible en /auth" };
  return { ok: true, token };
}
