import { Resend } from "resend";
import { env } from "./env";

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

/**
 * Sin `RESEND_API_KEY` (típico en local, antes de tener la cuenta de Resend
 * configurada) no se rompe nada — el link queda en el log del servidor en
 * vez de mandarse. Mismo criterio no-op que `rate-limit.ts` sin Upstash.
 */
export async function sendPasswordSetupEmail({
  to,
  fullName,
  link,
  isNewAccount,
}: {
  to: string;
  fullName: string;
  link: string;
  isNewAccount: boolean;
}): Promise<{ sent: boolean }> {
  const subject = isNewAccount ? "Creá tu clave — Cotizador Delta Seguros" : "Recuperar clave — Cotizador Delta Seguros";
  const intro = isNewAccount
    ? `Te dieron de alta en Cotizador Delta Seguros. Entrá al siguiente link para crear tu clave:`
    : `Pediste recuperar tu clave de Cotizador Delta Seguros. Entrá al siguiente link para crear una nueva:`;

  if (!resend) {
    console.warn(`[email] RESEND_API_KEY no configurado — no se envió correo a ${to}. Link: ${link}`);
    return { sent: false };
  }

  // `resend.emails.send()` nunca tira excepción por un error de la API —
  // lo devuelve adentro de la respuesta (`{ data: null, error: {...} }`),
  // así que había que chequearlo a mano. Antes este `if` no existía: el
  // correo podía fallar en silencio y el código igual devolvía `sent: true`.
  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to,
    subject,
    html: `
      <p>Hola ${fullName},</p>
      <p>${intro}</p>
      <p><a href="${link}">${link}</a></p>
      <p>El link vence en 24 horas. Si no pediste esto, podés ignorar el correo.</p>
    `,
  });
  if (error) {
    console.error(`[email] Resend rechazó el correo a ${to}: ${error.name} — ${error.message}`);
    return { sent: false };
  }
  return { sent: Boolean(data) };
}

/**
 * "Agregar y notificar" en el detalle de un siniestro (reunión 6-nov,
 * Workstream E.6) — la novedad ya quedó en el historial (`addClaimNote`);
 * esto manda además una copia por correo a quien el usuario escriba.
 * Mismo criterio no-op que arriba: sin `RESEND_API_KEY` queda en el log.
 */
export async function sendClaimNoteNotification({
  to,
  claimLabel,
  authorName,
  note,
  claimUrl,
}: {
  to: string;
  claimLabel: string;
  authorName: string;
  note: string;
  claimUrl: string;
}): Promise<{ sent: boolean }> {
  const subject = `Novedad en siniestro ${claimLabel} — Cotizador Delta Seguros`;

  if (!resend) {
    console.warn(`[email] RESEND_API_KEY no configurado — no se envió notificación a ${to}. Nota: ${note}`);
    return { sent: false };
  }

  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to,
    subject,
    html: `
      <p>${authorName} agregó una novedad al siniestro <strong>${claimLabel}</strong>:</p>
      <blockquote style="margin:0;padding-left:12px;border-left:3px solid #ccc;">${note}</blockquote>
      <p><a href="${claimUrl}">${claimUrl}</a></p>
    `,
  });
  if (error) {
    console.error(`[email] Resend rechazó la notificación a ${to}: ${error.name} — ${error.message}`);
    return { sent: false };
  }
  return { sent: Boolean(data) };
}

/**
 * Encuesta mensual de KPIs a un freelance (KPIS-REMUNERACION-VARIABLE.md
 * §3-4, Fase 2) — un solo correo consolidado por freelance, con link
 * personal de un solo uso. Mismo criterio no-op sin `RESEND_API_KEY`.
 */
export async function sendKpiSurveyInvitationEmail({
  to,
  fullName,
  link,
}: {
  to: string;
  fullName: string;
  link: string;
}): Promise<{ sent: boolean }> {
  const subject = "Encuesta mensual — Cotizador Delta Seguros";

  if (!resend) {
    console.warn(`[email] RESEND_API_KEY no configurado — no se envió encuesta a ${to}. Link: ${link}`);
    return { sent: false };
  }

  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to,
    subject,
    html: `
      <p>Hola ${fullName},</p>
      <p>Es momento de la encuesta mensual de atención de Delta Seguros. Entrá al siguiente link para responderla (toma unos minutos):</p>
      <p><a href="${link}">${link}</a></p>
      <p>El link es personal y de un solo uso.</p>
    `,
  });
  if (error) {
    console.error(`[email] Resend rechazó la encuesta a ${to}: ${error.name} — ${error.message}`);
    return { sent: false };
  }
  return { sent: Boolean(data) };
}

/**
 * Resultado individual de KPIs tras aprobar el ciclo (§6/§13, Fase 2) — a
 * cada colaborador, nunca el de un compañero. No bloqueante: si falla, el
 * bono queda aprobado igual (ver `approveKpiPayout`), solo se loguea acá.
 */
export async function sendKpiResultEmail({
  to,
  fullName,
  period,
  bonusGrossFormatted,
}: {
  to: string;
  fullName: string;
  period: string;
  bonusGrossFormatted: string;
}): Promise<{ sent: boolean }> {
  const subject = `Resultado KPIs ${period} — Cotizador Delta Seguros`;

  if (!resend) {
    console.warn(`[email] RESEND_API_KEY no configurado — no se envió resultado a ${to}. Bono: ${bonusGrossFormatted}`);
    return { sent: false };
  }

  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to,
    subject,
    html: `
      <p>Hola ${fullName},</p>
      <p>Ya está aprobado tu resultado de KPIs del período ${period}. Bono ganado (piloto, simulado): <strong>${bonusGrossFormatted}</strong>.</p>
      <p>El desglose completo está en "Mis resultados" dentro del sistema.</p>
    `,
  });
  if (error) {
    console.error(`[email] Resend rechazó el resultado a ${to}: ${error.name} — ${error.message}`);
    return { sent: false };
  }
  return { sent: Boolean(data) };
}
