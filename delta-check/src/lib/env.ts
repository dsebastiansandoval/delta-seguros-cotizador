import { z } from "zod";
import { config } from "dotenv";

// Next.js ya carga .env.local por su cuenta antes de ejecutar cualquier
// código; los scripts standalone (seed, drizzle-kit) no pasan por ahí.
// `override: false` hace que esto sea un no-op inofensivo bajo Next —
// nunca pisa lo que Next ya puso en process.env.
config({ path: ".env.local", override: false });

/**
 * Valida las variables de entorno una sola vez, al arrancar. Si falta algo
 * requerido, el build/arranque falla aquí — no a mitad de una request.
 * Ver ARCHITECTURE.md §1.
 */
const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  AUTH_SECRET: z.string().min(1, "Generar con: npx auth secret"),

  // Opcionales en desarrollo: sin credenciales, el provider correspondiente
  // simplemente no se registra en auth.ts (ver ARCHITECTURE.md §11.3).
  AUTH_MICROSOFT_ENTRA_ID_ID: z.string().optional(),
  AUTH_MICROSOFT_ENTRA_ID_SECRET: z.string().optional(),
  AUTH_MICROSOFT_ENTRA_ID_ISSUER: z.string().optional(),
  AUTH_GOOGLE_ID: z.string().optional(),
  AUTH_GOOGLE_SECRET: z.string().optional(),

  UPSTASH_REDIS_REST_URL: z.string().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),

  // Resend — correos de "crear clave"/"recuperar clave". Sin esto, el link
  // queda solo en el log del servidor (útil en local) en vez de romper el
  // arranque — mismo criterio que Upstash/EcuadorAPI arriba.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Cotizador Delta Seguros <onboarding@resend.dev>"),
  APP_URL: z.string().default("http://localhost:3000"),

  // EcuadorAPI (placa $0.02/consulta, fecha de nacimiento $0.01/consulta) —
  // opcional: sin esto, esos autocompletados quedan deshabilitados (ERROR),
  // no rompe el arranque. Nombres por cédula/RUC no la necesitan, van
  // directo al SRI gratis.
  ECUADOR_API_KEY: z.string().optional(),

  // Fallback de cédula/RUC cuando el SRI no encuentra a la persona
  // (WebServices.ec, $0.05/cédula — $0.04/RUC). Opcional: sin esto, el
  // fallback simplemente no se intenta y el flujo queda como antes (NOT_FOUND
  // del SRI pasa directo al usuario, campos a mano).
  WEBSERVICES_EC_API_KEY: z.string().optional(),

  // Equisuiza (SESA) — cotización de Autos por API (nov-2026). Opcional:
  // sin EQUISUIZA_SUBSCRIPTION_KEY, el gateway devuelve NOT_CONFIGURED y esa
  // aseguradora sigue cotizándose a mano, como hoy. USER_CODE es
  // "parametrizable" (Danilo, nov-2026) y en staging cualquier valor sirve —
  // el Postman trae "admin"/"USRDIRECTOS"/"doviedo" según el endpoint, todos
  // funcionan igual. ORIGIN_CODE **no** es libre: probado en vivo contra
  // staging (2026-12-05) que con "Cotizador Delta Seguros" (inventado)
  // `datosVehiculo` responde codigo:500 en cualquier placa, y con
  // "Web Corredores" (el valor real del Postman, mismo texto que
  // EQUISUIZA_IDENTITY.channel) responde 200 con los datos del vehículo. En
  // producción puede cambiar si Equisuiza asigna uno específico a Delta
  // Seguros. BASE_URL cambia de staging a producción sin cambiar la forma de
  // los payloads (mismo criterio que STAGING.md).
  EQUISUIZA_SUBSCRIPTION_KEY: z.string().optional(), // header Ocp-Apim-Subscription-Key
  EQUISUIZA_BASE_URL: z.string().default("https://apimgr.equinoccialonline.com/cotizacion/staging"),
  EQUISUIZA_USER_CODE: z.string().default("admin"),
  EQUISUIZA_ORIGIN_CODE: z.string().default("Web Corredores"),

  // AIG (Metropolitana) — cotización de Autos por API, productos iGAuto y
  // Kilómetros Paquete (nov-2026, Wilber Íñiguez). A diferencia de Equisuiza,
  // la autenticación no usa un secreto nuestro: el token se genera pasando el
  // correo que AIG autorizó de su lado (`info@deltaseguros.com.ec`), así que
  // AIG_CORREO_USUARIO no es sensible — solo marca qué cuenta de pruebas usar.
  // Opcional igual que las demás integraciones: sin esto, el gateway devuelve
  // NOT_CONFIGURED y AIG sigue cotizándose a mano, como hoy.
  // AIG_BASE_URL puede apuntar directo al middleware o a nuestro proxy de IP
  // fija (ver infra/aig-static-ip-proxy/) si AIG exige whitelist de IP de
  // origen. AIG_PROXY_SECRET es opcional: solo aplica si se usa el proxy, para
  // que no quede como relay abierto hacia AIG — se manda como header y el
  // proxy lo valida antes de reenviar.
  AIG_BASE_URL: z.string().default("https://middleware-preproduccion.portalaig.com"),
  AIG_CORREO_USUARIO: z.string().optional(),
  AIG_EMPRESA: z.string().default("AIGMETROPOLITANA"),
  AIG_PROXY_SECRET: z.string().optional(),

  // Generali — cotización de Autos por API ("API - Tarificador", sandbox DEV,
  // dic-2026, Pamela Caviedes). Autenticación con correo + clave que Generali
  // asignó a Delta (POST /auth → idToken de Cognito). GENERALI_PASSWORD es
  // secreto: solo en Vercel/.env.local, nunca en el repo. GENERALI_BROKER_CODE
  // es el "código interno de bróker" de Delta en Generali — el PDF dice
  // "confirmar con comercial el código a enviar", así que no tiene default.
  // Sin las tres (correo, clave, código de bróker), el gateway devuelve
  // NOT_CONFIGURED y Generali sigue cotizándose a mano, como hoy. BASE_URL
  // apunta al stage `dev` (sandbox) — producción será otra URL/stage.
  GENERALI_BASE_URL: z.string().default("https://5l12beu8ul.execute-api.us-east-1.amazonaws.com/dev"),
  GENERALI_EMAIL: z.string().optional(),
  GENERALI_PASSWORD: z.string().optional(),
  GENERALI_BROKER_CODE: z.string().optional(),
  GENERALI_PRODUCT_CODE: z.string().default("89"),

  // Atlántida — cotización de Autos por API (ambiente no productivo, dic-2026,
  // Lorena). Autenticación OAuth2 client_credentials contra Cognito
  // (ATLANTIDA_TOKEN_URL) con ATLANTIDA_CLIENT_ID/SECRET, ambos secretos: solo
  // en Vercel/.env.local, nunca en el repo. ATLANTIDA_BROKER_RUC y
  // ATLANTIDA_BROKER_BRANCH son fijos del bróker (Delta), no secretos — se
  // mandan tal cual en cada request. Sin client id/secret, el gateway
  // devuelve NOT_CONFIGURED y Atlántida sigue cotizándose a mano, como hoy.
  ATLANTIDA_BASE_URL: z.string().default("https://nonprod-api-auto.segurosatlantida.ec/general-services-hdi/autoQuoteLT"),
  ATLANTIDA_TOKEN_URL: z.string().default("https://nonprod-api-auto.auth.us-east-1.amazoncognito.com/oauth2/token"),
  ATLANTIDA_CLIENT_ID: z.string().optional(),
  ATLANTIDA_CLIENT_SECRET: z.string().optional(),
  ATLANTIDA_BROKER_RUC: z.string().optional(),
  ATLANTIDA_BROKER_BRANCH: z.string().optional(),

  // Adjuntos de Siniestros (AWS S3, Workstream F.1/E.5 de la reunión 6-nov).
  // Opcionales en conjunto: sin las 4, la sección de adjuntos se oculta/avisa
  // "no configurado" en vez de romper la página — mismo criterio que el
  // resto de integraciones de pago de este proyecto.
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
  AWS_S3_BUCKET_ATTACHMENTS: z.string().optional(),

  // Dispara los Vercel Cron de KPIs (envío de encuesta día 20, corte día 27
  // — Fase 2). Vercel lo manda solo como `Authorization: Bearer` cuando hay
  // un cron configurado; opcional porque sin él las rutas /api/cron/* devuelven
  // 401 en vez de romper el arranque (mismo criterio que el resto de
  // integraciones), simplemente el cron nunca corre hasta que se configure.
  CRON_SECRET: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Variables de entorno inválidas:", parsed.error.flatten().fieldErrors);
  throw new Error("Variables de entorno inválidas — revisa .env.local contra .env.example");
}

export const env = parsed.data;
