import { and, asc, eq, inArray, isNotNull, notInArray } from "drizzle-orm";
import type { Db } from "@/db";
import { insurers } from "@/db/schema/catalog";
import { quoteInsurerSettings, quoteOptions, quoteRisks, quotes } from "@/db/schema/quoting";
import { clients, vehicles } from "@/db/schema/clients";
import { comparisonService } from "../services/comparison.service";
import { breakdownForNet, type PremiumBreakdown } from "../services/premium.calculator";
import type { CoverageType } from "./excel-rates";
import {
  INSURER_OFFER_PROFILES,
  KM_OFFER_PROFILE,
  KM_OFFER_ROWS,
  OFFER_COVERAGE_ROWS,
  effectiveRcAmountCents,
  type InsurerOfferProfile,
  type OfferCell,
  type OfferCoverageKey,
} from "./insurer-offer-profiles";
import { buildOfferColumn, type OfferColumn, type RiskPremium } from "./offer-sheet";
import { applyDeductibleOverride, loadDeductibleOverrides, type DeductibleOverride } from "./deductible-override.repo";

const ENGINE_CODES = new Set(["LATINA", "CONDOR"]);
// Aseguradoras que cotizan solas contra su propia API ("Obtener planes") en
// vez de motor local (ENGINE_CODES) o prima digitada a mano — ver
// aig-quote-sync.service.ts / equisuiza-quote-sync.service.ts /
// generali-quote-sync.service.ts. "SESA" es el código interno de Equisuiza
// (ver seed.ts, displayNames).
const API_QUOTE_CODES = new Set(["AIG", "SESA", "GENERALI", "ATLANTIDA"]);

const EMPTY_ROWS = Object.fromEntries(OFFER_COVERAGE_ROWS.map((r) => [r.key, {}])) as Record<OfferCoverageKey, OfferCell>;

/** Opciones de los selectores de DATOS OFERTA para una aseguradora. */
export type InsurerOptions = InsurerOfferProfile["options"];

function annualProfile(code: string, overridesByInsurerId: Map<string, DeductibleOverride>, insurerId: string): InsurerOfferProfile | null {
  const base = INSURER_OFFER_PROFILES[code] ?? null;
  return applyDeductibleOverride(base, overridesByInsurerId.get(insurerId));
}

const kmOptions: InsurerOptions = KM_OFFER_PROFILE.options;

export type ConfigurationRisk = {
  id: string;
  riskNumber: number;
  label: string;
  insuredValueCents: number;
  extrasValueCents: number;
};

export type ConfigurationPremium = {
  quoteOptionId: string;
  riskId: string;
  kmBracket: number | null;
  netPremiumCents: number | null;
  totalPremiumCents: number | null;
  ratePercentApplied: string | null;
};

export type ConfigurationColumn = {
  insurerId: string;
  code: string;
  name: string;
  isEngine: boolean;
  isApiQuotable: boolean;
  settings: {
    included: boolean;
    /** "Obtener planes" no pudo cotizar todos los riesgos (lista negra, semáforo, tipo de vehículo no permitido, etc.) — ver equisuiza-quote-sync.service.ts. El agente no puede marcar "Mostrar en oferta" mientras esto sea `true`. */
    apiBlocked: boolean;
    apiBlockReason: string | null;
    coverageType: CoverageType;
    amparoPatrimonial: boolean;
    rcAmountCents: number | null;
    gmAmountCents: number | null;
    partialDeductible: string | null;
    totalLossDeductible: string | null;
  };
  options: InsurerOptions;
  premiums: ConfigurationPremium[];
};

export type OfferConfiguration = {
  quote: {
    id: string;
    code: string;
    modality: "ANUAL" | "POR_KM";
    status: "BORRADOR" | "ENVIADA" | "ACEPTADA" | "VENCIDA";
    clientName: string | null;
  };
  risks: ConfigurationRisk[];
  columns: ConfigurationColumn[];
};

export type SettingsInput = {
  insurerId: string;
  included: boolean;
  coverageType: CoverageType;
  amparoPatrimonial: boolean;
  rcAmountCents: number | null;
  gmAmountCents: number | null;
  partialDeductible: string | null;
  totalLossDeductible: string | null;
};

export class OfferConfigurationError extends Error {}

/** Un valor elegido tiene que ser una opción real del perfil (o el valor que ya estaba). */
function assertAllowed<T>(value: T | null, allowed: T[] | undefined, current: T | null, label: string) {
  if (value == null || value === current) return;
  if (!allowed?.includes(value)) throw new OfferConfigurationError(`Valor no permitido para ${label}`);
}

function partsCombinations(options: InsurerOptions): string[] | undefined {
  const parts = options.partialDeductibleParts;
  if (!parts) return options.partialDeductible;
  return parts.vs.flatMap((vs) => parts.va.flatMap((va) => parts.min.map((min) => `${vs}${va}${min}`)));
}

async function loadRisks(tx: Db, quoteId: string): Promise<ConfigurationRisk[]> {
  const rows = await tx
    .select({
      id: quoteRisks.id,
      riskNumber: quoteRisks.riskNumber,
      insuredValueCents: quoteRisks.insuredValueCents,
      extrasValueCents: quoteRisks.extrasValueCents,
      plate: vehicles.plate,
      brand: vehicles.brand,
      model: vehicles.model,
      year: vehicles.year,
    })
    .from(quoteRisks)
    .leftJoin(vehicles, eq(vehicles.id, quoteRisks.vehicleId))
    .where(eq(quoteRisks.quoteId, quoteId))
    .orderBy(asc(quoteRisks.riskNumber));

  return rows.map((r) => ({
    id: r.id,
    riskNumber: r.riskNumber,
    // OFERTA!C37: MARCA MODELO PLACA AÑO
    label: r.brand ? `${r.brand} ${r.model} ${r.plate} ${r.year}` : `Riesgo ${r.riskNumber}`,
    insuredValueCents: r.insuredValueCents ?? 0,
    extrasValueCents: r.extrasValueCents ?? 0,
  }));
}

export const offerService = {
  /** Crea la configuración por defecto (estado inicial de DATOS OFERTA) para las aseguradoras que falten. */
  async ensureSettings(tx: Db, organizationId: string, quoteId: string) {
    const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
    if (!quote) throw new Error("Cotización no encontrada");
    const isKm = quote.modality === "POR_KM";

    const candidates = await tx
      .select({ id: insurers.id, code: insurers.code })
      .from(insurers)
      .where(
        and(
          eq(insurers.branch, "AUTOS"),
          eq(insurers.isActive, true),
          ...(isKm ? [eq(insurers.supportsKm, true)] : []),
        ),
      );
    const existing = await tx
      .select({ insurerId: quoteInsurerSettings.insurerId })
      .from(quoteInsurerSettings)
      .where(eq(quoteInsurerSettings.quoteId, quoteId));
    const have = new Set(existing.map((e) => e.insurerId));
    const overrides = isKm ? new Map<string, DeductibleOverride>() : await loadDeductibleOverrides(tx);

    const rows = candidates
      .filter((insurer) => !have.has(insurer.id))
      .map((insurer) => {
        if (isKm) {
          return {
            organizationId,
            quoteId,
            insurerId: insurer.id,
            included: true,
            amparoPatrimonial: false,
            rcAmountCents: KM_OFFER_PROFILE.defaults.rcAmount * 100,
            gmAmountCents: null,
            partialDeductible: KM_OFFER_PROFILE.defaults.partialDeductible,
            totalLossDeductible: KM_OFFER_PROFILE.defaults.totalLossDeductible,
            coverageSnapshot: KM_OFFER_ROWS,
          };
        }
        const profile = annualProfile(insurer.code, overrides, insurer.id);
        return {
          organizationId,
          quoteId,
          insurerId: insurer.id,
          // DATOS OFERTA fila 65: todas arrancan ocultas; se muestran al cotizarlas.
          included: false,
          amparoPatrimonial: profile?.defaults.amparoPatrimonial ?? false,
          rcAmountCents: profile ? profile.defaults.rcAmount * 100 : null,
          gmAmountCents: profile ? profile.defaults.gmAmount * 100 : null,
          partialDeductible: profile?.defaults.partialDeductible ?? null,
          totalLossDeductible: profile?.defaults.totalLossDeductible ?? null,
          coverageSnapshot: profile?.rows ?? EMPTY_ROWS,
        };
      });
    if (rows.length) await tx.insert(quoteInsurerSettings).values(rows);
  },

  /**
   * Al crear la cotización, muestra en la oferta las aseguradoras que ya
   * tenían una prima digitada de antes (ej. un borrador retomado). Excluye
   * Latina/Cóndor a propósito: esas se calculan solas apenas se genera la
   * comparativa (`repriceEngines`, llamado justo antes de esto), así que
   * siempre "ya tienen prima" sin que el agente las haya elegido — sin este
   * filtro quedaban precargadas en "Configurar oferta" aunque nadie las
   * pidiera.
   */
  async includePricedInsurers(tx: Db, quoteId: string) {
    const priced = await tx
      .selectDistinct({ insurerId: quoteOptions.insurerId })
      .from(quoteOptions)
      .innerJoin(quoteRisks, eq(quoteRisks.id, quoteOptions.quoteRiskId))
      .innerJoin(insurers, eq(insurers.id, quoteOptions.insurerId))
      .where(
        and(
          eq(quoteRisks.quoteId, quoteId),
          isNotNull(quoteOptions.netPremiumCents),
          notInArray(insurers.code, [...ENGINE_CODES]),
        ),
      );
    if (!priced.length) return;
    await tx
      .update(quoteInsurerSettings)
      .set({ included: true })
      .where(
        and(
          eq(quoteInsurerSettings.quoteId, quoteId),
          inArray(
            quoteInsurerSettings.insurerId,
            priced.map((p) => p.insurerId),
          ),
        ),
      );
  },

  /**
   * Aplica el selector de tarjetas de aseguradora de "Nueva cotización"
   * (pedido de David, nov-2026): el agente elige quién participa antes de
   * llenar el resto del formulario, en vez de descubrir en "Configurar
   * oferta" que las 13 arrancan ocultas. Se corre al final de
   * `generateComparison` a propósito — pisa lo que `includePricedInsurers`
   * haya prendido solo, porque la elección explícita del agente manda.
   * Un array vacío es válido (desmarcó todas): se toma literal, no como
   * "no se tocó nada" — para "no tocar nada" el llamador pasa `undefined`
   * y ni siquiera llama a esta función (ver generateComparison).
   */
  async applyInsurerSelection(tx: Db, quoteId: string, selectedInsurerIds: string[]) {
    await tx.update(quoteInsurerSettings).set({ included: false }).where(eq(quoteInsurerSettings.quoteId, quoteId));
    if (selectedInsurerIds.length) {
      await tx
        .update(quoteInsurerSettings)
        .set({ included: true })
        .where(
          and(eq(quoteInsurerSettings.quoteId, quoteId), inArray(quoteInsurerSettings.insurerId, selectedInsurerIds)),
        );
    }
  },

  async getConfiguration(tx: Db, quoteId: string): Promise<OfferConfiguration | null> {
    const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
    if (!quote) return null;
    const isKm = quote.modality === "POR_KM";

    const [client] = await tx
      .select({ firstName: clients.firstName, lastName: clients.lastName, businessName: clients.businessName })
      .from(clients)
      .where(eq(clients.id, quote.clientId))
      .limit(1);
    const clientName = client
      ? (client.businessName ?? [client.firstName, client.lastName].filter(Boolean).join(" ")) || null
      : null;

    const risks = await loadRisks(tx, quoteId);

    const settingsRows = await tx
      .select({ settings: quoteInsurerSettings, code: insurers.code, name: insurers.name })
      .from(quoteInsurerSettings)
      .innerJoin(insurers, eq(insurers.id, quoteInsurerSettings.insurerId))
      .where(eq(quoteInsurerSettings.quoteId, quoteId));

    const premiumRows = await tx
      .select({
        quoteOptionId: quoteOptions.id,
        insurerId: quoteOptions.insurerId,
        riskId: quoteOptions.quoteRiskId,
        kmBracket: quoteOptions.kmBracket,
        netPremiumCents: quoteOptions.netPremiumCents,
        totalPremiumCents: quoteOptions.totalPremiumCents,
        ratePercentApplied: quoteOptions.ratePercentApplied,
      })
      .from(quoteOptions)
      .innerJoin(quoteRisks, eq(quoteRisks.id, quoteOptions.quoteRiskId))
      .where(eq(quoteRisks.quoteId, quoteId))
      .orderBy(asc(quoteRisks.riskNumber), asc(quoteOptions.kmBracket));

    const overrides = isKm ? new Map<string, DeductibleOverride>() : await loadDeductibleOverrides(tx);

    // Mismo orden de columnas que DATOS OFERTA (C..O).
    const order = Object.keys(INSURER_OFFER_PROFILES);
    const columns = settingsRows
      .map(({ settings, code, name }) => {
        const profile = isKm ? null : annualProfile(code, overrides, settings.insurerId);
        const options = isKm ? kmOptions : (profile?.options ?? {});
        return {
          insurerId: settings.insurerId,
          code,
          name,
          isEngine: !isKm && ENGINE_CODES.has(code),
          isApiQuotable: API_QUOTE_CODES.has(code),
          settings: {
            included: settings.included,
            apiBlocked: settings.apiBlocked,
            apiBlockReason: settings.apiBlockReason,
            coverageType: settings.coverageType,
            amparoPatrimonial: settings.amparoPatrimonial,
            rcAmountCents: effectiveRcAmountCents(profile, options, settings.rcAmountCents),
            gmAmountCents: settings.gmAmountCents,
            partialDeductible: settings.partialDeductible,
            totalLossDeductible: settings.totalLossDeductible,
          },
          options,
          premiums: premiumRows.filter((p) => p.insurerId === settings.insurerId),
        };
      })
      .sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));

    return {
      quote: { id: quote.id, code: quote.code, modality: quote.modality, status: quote.status, clientName },
      risks,
      columns,
    };
  },

  /**
   * Guarda la configuración (DATOS OFERTA) y las primas digitadas, y recalcula
   * Latina/Cóndor. Cada valor elegido se valida contra las opciones del perfil
   * — no se aceptan montos o textos que no existan en el Excel.
   */
  async saveConfiguration(
    tx: Db,
    quoteId: string,
    input: { settings: SettingsInput[]; premiums: Array<{ quoteOptionId: string; premiumCents: number | null }> },
  ) {
    const config = await this.getConfiguration(tx, quoteId);
    if (!config) throw new OfferConfigurationError("Cotización no encontrada");
    const columnsById = new Map(config.columns.map((c) => [c.insurerId, c]));

    for (const s of input.settings) {
      const column = columnsById.get(s.insurerId);
      if (!column) throw new OfferConfigurationError("Aseguradora no pertenece a esta cotización");
      const { options, settings: current } = column;
      assertAllowed(s.rcAmountCents, options.rc?.map((v) => v * 100), current.rcAmountCents, `RC de ${column.name}`);
      assertAllowed(s.gmAmountCents, options.gm?.map((v) => v * 100), current.gmAmountCents, `GM de ${column.name}`);
      assertAllowed(s.partialDeductible, partsCombinations(options), current.partialDeductible, `deducible de ${column.name}`);
      assertAllowed(s.totalLossDeductible, options.totalLossDeductible, current.totalLossDeductible, `pérdida total de ${column.name}`);

      // No confiable desde el form: aunque el checkbox llegue marcado
      // (deshabilitado en la UI, pero nada impide un POST a mano), una
      // aseguradora que "Obtener planes" no pudo cotizar completa nunca se
      // puede mostrar en la oferta.
      const included = current.apiBlocked ? false : s.included;

      await tx
        .update(quoteInsurerSettings)
        .set({
          included,
          coverageType: s.coverageType,
          amparoPatrimonial: s.amparoPatrimonial,
          rcAmountCents: s.rcAmountCents ?? current.rcAmountCents,
          gmAmountCents: s.gmAmountCents ?? current.gmAmountCents,
          partialDeductible: s.partialDeductible ?? current.partialDeductible,
          totalLossDeductible: s.totalLossDeductible ?? current.totalLossDeductible,
          updatedAt: new Date(),
        })
        .where(and(eq(quoteInsurerSettings.quoteId, quoteId), eq(quoteInsurerSettings.insurerId, s.insurerId)));
    }

    const manualOptions = new Map(
      config.columns
        .filter((c) => !c.isEngine)
        .flatMap((c) => c.premiums.map((p) => [p.quoteOptionId, p] as const)),
    );
    for (const { quoteOptionId, premiumCents } of input.premiums) {
      const current = manualOptions.get(quoteOptionId);
      if (!current) throw new OfferConfigurationError("Prima de una opción que no se digita a mano");
      const currentValue = config.quote.modality === "POR_KM" ? current.totalPremiumCents : current.netPremiumCents;
      if (currentValue === premiumCents) continue;
      await comparisonService.setManualPremium(tx, quoteOptionId, premiumCents);
    }

    await comparisonService.repriceEngines(tx, quoteId);
  },

  /** Hoja OFERTA (anual) u OFERTA KM, lista para la web y el PDF. */
  async getOfferSheet(tx: Db, quoteId: string): Promise<OfferSheet | null> {
    const config = await this.getConfiguration(tx, quoteId);
    if (!config) return null;

    const snapshots = await tx
      .select({ insurerId: quoteInsurerSettings.insurerId, snapshot: quoteInsurerSettings.coverageSnapshot })
      .from(quoteInsurerSettings)
      .where(eq(quoteInsurerSettings.quoteId, quoteId));
    const snapshotByInsurer = new Map(snapshots.map((s) => [s.insurerId, s.snapshot]));
    const riskNumberById = new Map(config.risks.map((r) => [r.id, r.riskNumber]));

    if (config.quote.modality === "POR_KM") {
      const column = config.columns[0];
      if (!column) return { kind: "KM", generated: false, quote: config.quote, risks: config.risks, km: null };
      return {
        kind: "KM",
        generated: column.premiums.length > 0,
        quote: config.quote,
        risks: config.risks,
        km: {
          insurerCode: column.code,
          insurerName: column.name,
          rows: (snapshotByInsurer.get(column.insurerId) as typeof KM_OFFER_ROWS) ?? KM_OFFER_ROWS,
          rcAmountCents: column.settings.rcAmountCents,
          partialDeductible: column.settings.partialDeductible ?? "",
          totalLossDeductible: column.settings.totalLossDeductible ?? "",
          brackets: column.premiums.map((p) => ({
            quoteOptionId: p.quoteOptionId,
            riskNumber: riskNumberById.get(p.riskId) ?? 1,
            kmBracket: p.kmBracket ?? 0,
            ratePercentApplied: p.ratePercentApplied,
            totals: p.netPremiumCents != null ? breakdownForNet(p.netPremiumCents) : null,
          })),
        },
      };
    }

    const columns = config.columns
      // Marcada como incluida pero sin ninguna prima neta digitada todavía
      // (Latina/Cóndor siempre tienen la suya ya calculada — esto solo
      // afecta a las manuales que el agente marcó pero no llenó) no debe
      // aparecer en la comparativa: mostraría una columna vacía/engañosa.
      // `apiBlocked` puede convivir con `included: true` o con primas de una
      // corrida anterior (ver equisuiza-quote-sync.service.ts) — sin este
      // chequeo, una aseguradora que "Obtener planes" ya no pudo cotizar
      // seguiría apareciendo en la comparativa/PDF del cliente.
      .filter((c) => c.settings.included && !c.settings.apiBlocked && c.premiums.some((p) => p.netPremiumCents != null))
      .map((c) =>
        buildOfferColumn({
          insurerId: c.insurerId,
          insurerCode: c.code,
          insurerName: c.name,
          snapshot: (snapshotByInsurer.get(c.insurerId) as Record<OfferCoverageKey, OfferCell>) ?? EMPTY_ROWS,
          settings: c.settings,
          risks: c.premiums.map<RiskPremium>((p) => ({
            quoteOptionId: p.quoteOptionId,
            riskNumber: riskNumberById.get(p.riskId) ?? 1,
            netPremiumCents: p.netPremiumCents,
            ratePercentApplied: p.ratePercentApplied,
          })),
        }),
      );
    // "Generada" = ya hay al menos una aseguradora incluida con prima neta
    // (no solo que existan filas — esas se crean todas desde el inicio,
    // vacías, al generar la comparativa por primera vez).
    return { kind: "ANUAL", generated: columns.length > 0, quote: config.quote, risks: config.risks, columns };
  },
};

export type KmBracketOffer = {
  quoteOptionId: string;
  riskNumber: number;
  kmBracket: number;
  ratePercentApplied: string | null;
  totals: PremiumBreakdown | null;
};

export type OfferSheet =
  | { kind: "ANUAL"; generated: boolean; quote: OfferConfiguration["quote"]; risks: ConfigurationRisk[]; columns: OfferColumn[] }
  | {
      kind: "KM";
      generated: boolean;
      quote: OfferConfiguration["quote"];
      risks: ConfigurationRisk[];
      km: {
        insurerCode: string;
        insurerName: string;
        rows: typeof KM_OFFER_ROWS;
        rcAmountCents: number | null;
        partialDeductible: string;
        totalLossDeductible: string;
        brackets: KmBracketOffer[];
      } | null;
    };
