"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { withOrganization } from "@/db";
import { requireBranch, requirePermission } from "@/domains/identity/services/rbac.service";
import {
  OfferConfigurationError,
  offerService,
  type SettingsInput,
} from "@/domains/quoting/offer/offer.service";
import { dollarsToCents } from "@/domains/shared/money";
import { audit } from "@/domains/shared/audit";
import { rateLimit } from "@/lib/rate-limit";
import { premiumFromTotal } from "@/domains/quoting/services/premium.calculator";
import { aigQuoteSyncService, type AigSyncResult } from "@/domains/quoting/services/aig-quote-sync.service";
import { equisuizaQuoteSyncService, type EquisuizaSyncResult } from "@/domains/quoting/services/equisuiza-quote-sync.service";
import { generaliQuoteSyncService, type GeneraliSyncResult } from "@/domains/quoting/services/generali-quote-sync.service";
import { atlantidaQuoteSyncService, type AtlantidaSyncResult } from "@/domains/quoting/services/atlantida-quote-sync.service";
import type { ActionResult } from "./quote.actions";

export async function getOfferConfiguration(quoteId: string) {
  const session = await requirePermission("quote:read");
  requireBranch(session, "AUTOS");
  return withOrganization(session.organizationId, (tx) => offerService.getConfiguration(tx, quoteId));
}

/**
 * Tasa en vivo para Auto x Km mientras se digita la prima total del portal —
 * sin guardar. A diferencia de la prima neta anual (que es la tasa tal
 * cual), acá la neta se despeja de la total con `premiumFromTotal` (impuestos
 * + derechos de emisión de por medio), así que no se puede calcular en el
 * navegador sin reimplementar esa lógica (protegida contra duplicación en
 * premium.calculator.ts, DRY — ARCHITECTURE.md §2); por eso esto vive en el
 * servidor y el cliente lo llama con un debounce en vez de recalcular local.
 */
export async function previewKmRate(totalDollars: number, valueCents: number): Promise<string | null> {
  await requirePermission("quote:read");
  if (!(totalDollars > 0) || !(valueCents > 0)) return null;
  try {
    const breakdown = premiumFromTotal(dollarsToCents(totalDollars));
    return (breakdown.netPremiumCents / valueCents).toFixed(5);
  } catch {
    return null;
  }
}

export async function getOfferSheet(quoteId: string) {
  const session = await requirePermission("quote:read");
  requireBranch(session, "AUTOS");
  return withOrganization(session.organizationId, (tx) => offerService.getOfferSheet(tx, quoteId));
}

const uuid = z.uuid();
const money = z.union([z.literal(""), z.coerce.number().nonnegative()]);
const coverageType = z.enum(["TODO_RIESGO", "SOLO_PERDIDA_TOTAL"]);

// El navegador envía los saltos de línea de un <option> como \r\n; el perfil usa \n.
function text(formData: FormData, name: string): string | null {
  const value = formData.get(name);
  return typeof value === "string" && value !== "" ? value.replace(/\r\n/g, "\n") : null;
}

function cents(formData: FormData, name: string): number | null {
  const parsed = money.safeParse(formData.get(name) ?? "");
  if (!parsed.success) throw new OfferConfigurationError("Monto inválido");
  return parsed.data === "" ? null : dollarsToCents(parsed.data);
}

/** Lee la grilla de DATOS OFERTA: campos `<campo>:<insurerId>` y `premium:<quoteOptionId>`. */
function parseConfiguration(formData: FormData) {
  const settings: SettingsInput[] = formData.getAll("insurerId").map((raw) => {
    const insurerId = uuid.parse(raw);
    const vs = text(formData, `partialVs:${insurerId}`);
    const va = text(formData, `partialVa:${insurerId}`);
    const min = text(formData, `partialMin:${insurerId}`);
    return {
      insurerId,
      included: formData.get(`included:${insurerId}`) === "on",
      coverageType: coverageType.parse(formData.get(`coverageType:${insurerId}`) ?? "TODO_RIESGO"),
      amparoPatrimonial: formData.get(`amparo:${insurerId}`) === "on",
      rcAmountCents: cents(formData, `rc:${insurerId}`),
      gmAmountCents: cents(formData, `gm:${insurerId}`),
      partialDeductible: vs && va && min ? `${vs}${va}${min}` : text(formData, `partial:${insurerId}`),
      totalLossDeductible: text(formData, `totalLoss:${insurerId}`),
    };
  });

  const premiums = formData.getAll("premiumOptionId").map((raw) => {
    const quoteOptionId = uuid.parse(raw);
    const premiumCents = cents(formData, `premium:${quoteOptionId}`);
    if (premiumCents === 0) throw new OfferConfigurationError("La prima debe ser mayor a 0");
    return { quoteOptionId, premiumCents };
  });

  return { settings, premiums };
}

/** Guarda DATOS OFERTA (configuración + primas) y lleva a la comparativa en formato OFERTA. */
export async function saveOfferConfiguration(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const session = await requirePermission("quote:create");
  requireBranch(session, "AUTOS");
  await rateLimit(`quote:${session.userId}`, { limit: 30, window: "1 m" });

  const quoteId = uuid.safeParse(formData.get("quoteId"));
  if (!quoteId.success) return { ok: false, errors: { form: ["Cotización inválida"] } };

  try {
    const input = parseConfiguration(formData);
    await withOrganization(session.organizationId, async (tx) => {
      await offerService.saveConfiguration(tx, quoteId.data, input);
      await audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "quote.offer_configured",
        entityType: "quotes",
        entityId: quoteId.data,
        metadata: { insurers: input.settings.filter((s) => s.included).length },
      });
    });
  } catch (error) {
    if (error instanceof OfferConfigurationError || error instanceof z.ZodError) {
      return { ok: false, errors: { form: [error instanceof OfferConfigurationError ? error.message : "Datos inválidos"] } };
    }
    throw error;
  }

  revalidatePath(`/cotizar/autos/${quoteId.data}/comparar`);
  if (formData.get("intent") === "save") {
    revalidatePath(`/cotizar/autos/${quoteId.data}/configurar`);
    return { ok: true, value: undefined };
  }
  redirect(`/cotizar/autos/${quoteId.data}/comparar`);
}

/** "Obtener planes AIG" — cotiza por API todos los riesgos de la cotización y guarda las primas que AIG devuelva. */
export async function fetchAigQuote(
  _prevState: ActionResult<AigSyncResult> | null,
  formData: FormData,
): Promise<ActionResult<AigSyncResult>> {
  const session = await requirePermission("quote:create");
  requireBranch(session, "AUTOS");
  await rateLimit(`aig-quote:${session.userId}`, { limit: 10, window: "1 m" });

  const quoteId = uuid.safeParse(formData.get("quoteId"));
  if (!quoteId.success) return { ok: false, errors: { form: ["Cotización inválida"] } };

  const result = await withOrganization(session.organizationId, async (tx) => {
    const sync = await aigQuoteSyncService.sync(tx, quoteId.data);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "quote.aig_quote_synced",
      entityType: "quotes",
      entityId: quoteId.data,
      metadata: { anyQuoted: sync.anyQuoted, risks: sync.risks },
    });
    return sync;
  });

  revalidatePath(`/cotizar/autos/${quoteId.data}/comparar`);
  revalidatePath(`/cotizar/autos/${quoteId.data}/configurar`);
  return { ok: true, value: result };
}

/** "Obtener planes Equisuiza" — mismo patrón que fetchAigQuote, para la aseguradora SESA/Equisuiza. */
export async function fetchEquisuizaQuote(
  _prevState: ActionResult<EquisuizaSyncResult> | null,
  formData: FormData,
): Promise<ActionResult<EquisuizaSyncResult>> {
  const session = await requirePermission("quote:create");
  requireBranch(session, "AUTOS");
  await rateLimit(`equisuiza-quote:${session.userId}`, { limit: 10, window: "1 m" });
  await rateLimit(`equisuiza-daily:${session.userId}`, { limit: 150, window: "24 h" });

  const quoteId = uuid.safeParse(formData.get("quoteId"));
  if (!quoteId.success) return { ok: false, errors: { form: ["Cotización inválida"] } };

  const result = await withOrganization(session.organizationId, async (tx) => {
    const sync = await equisuizaQuoteSyncService.sync(tx, quoteId.data);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "quote.equisuiza_quote_synced",
      entityType: "quotes",
      entityId: quoteId.data,
      metadata: { anyQuoted: sync.anyQuoted, risks: sync.risks },
    });
    return sync;
  });

  revalidatePath(`/cotizar/autos/${quoteId.data}/comparar`);
  revalidatePath(`/cotizar/autos/${quoteId.data}/configurar`);
  return { ok: true, value: result };
}

/** "Obtener planes Atlántida" — mismo patrón que fetchAigQuote, para Atlántida (WS Cotizador por API). */
export async function fetchAtlantidaQuote(
  _prevState: ActionResult<AtlantidaSyncResult> | null,
  formData: FormData,
): Promise<ActionResult<AtlantidaSyncResult>> {
  const session = await requirePermission("quote:create");
  requireBranch(session, "AUTOS");
  await rateLimit(`atlantida-quote:${session.userId}`, { limit: 10, window: "1 m" });

  const quoteId = uuid.safeParse(formData.get("quoteId"));
  if (!quoteId.success) return { ok: false, errors: { form: ["Cotización inválida"] } };

  const result = await withOrganization(session.organizationId, async (tx) => {
    const sync = await atlantidaQuoteSyncService.sync(tx, quoteId.data);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "quote.atlantida_quote_synced",
      entityType: "quotes",
      entityId: quoteId.data,
      metadata: { anyQuoted: sync.anyQuoted, risks: sync.risks },
    });
    return sync;
  });

  revalidatePath(`/cotizar/autos/${quoteId.data}/comparar`);
  revalidatePath(`/cotizar/autos/${quoteId.data}/configurar`);
  return { ok: true, value: result };
}

/** "Obtener planes Generali" — mismo patrón que fetchAigQuote, para Generali (tarificador por API). */
export async function fetchGeneraliQuote(
  _prevState: ActionResult<GeneraliSyncResult> | null,
  formData: FormData,
): Promise<ActionResult<GeneraliSyncResult>> {
  const session = await requirePermission("quote:create");
  requireBranch(session, "AUTOS");
  await rateLimit(`generali-quote:${session.userId}`, { limit: 10, window: "1 m" });

  const quoteId = uuid.safeParse(formData.get("quoteId"));
  if (!quoteId.success) return { ok: false, errors: { form: ["Cotización inválida"] } };

  const result = await withOrganization(session.organizationId, async (tx) => {
    const sync = await generaliQuoteSyncService.sync(tx, quoteId.data);
    await audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "quote.generali_quote_synced",
      entityType: "quotes",
      entityId: quoteId.data,
      metadata: { anyQuoted: sync.anyQuoted, risks: sync.risks },
    });
    return sync;
  });

  revalidatePath(`/cotizar/autos/${quoteId.data}/comparar`);
  revalidatePath(`/cotizar/autos/${quoteId.data}/configurar`);
  return { ok: true, value: result };
}
