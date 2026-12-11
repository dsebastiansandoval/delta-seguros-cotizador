import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, organizationId, timestamps } from "./_helpers";
import {
  autoCoverageTypeEnum,
  branchEnum,
  modalityEnum,
  operationTypeEnum,
  paymentMethodEnum,
  quoteSourceEnum,
  quoteStatusEnum,
} from "./enums";
import { clients, insuredGroups, vehicles } from "./clients";
import { coverages, insurers } from "./catalog";
import { users } from "./identity";

/** 🏢 Nueva o renovación. `code` es el correlativo visible tipo COT-2026-00184. */
export const quotes = pgTable("quotes", {
  id: id(),
  organizationId: organizationId(),
  code: text("code").notNull(),
  clientId: uuid("client_id")
    .notNull()
    .references(() => clients.id),
  agentId: uuid("agent_id")
    .notNull()
    .references(() => users.id),
  branch: branchEnum("branch").notNull(),
  operationType: operationTypeEnum("operation_type").notNull(),
  status: quoteStatusEnum("status").notNull().default("BORRADOR"),
  // ANUAL o POR_KM (solo Autos) — antes solo vivía en cada quote_option, así
  // que un borrador guardado sin correr el comparador todavía no tenía
  // dónde recordar cuál había elegido el agente. "Guardar borrador" +
  // "Generar comparativa" después necesitan saberlo.
  modality: modalityEnum("modality").notNull().default("ANUAL"),
  previousInsurerId: uuid("previous_insurer_id").references(() => insurers.id),
  previousPolicyNumber: text("previous_policy_number"),
  previousExpiryDate: date("previous_expiry_date"),
  // DATOS VH!H18 (prima vencida) y D20 (inicio de vigencia de la póliza anterior).
  previousPremiumCents: bigint("previous_premium_cents", { mode: "number" }),
  previousStartDate: date("previous_start_date"),
  validUntil: date("valid_until"),
  ...timestamps,
});

/**
 * 🏢 Correlativo real de `quotes.code` (COT-<año>-00001, 00002...) por
 * organización y año — reemplaza el sufijo aleatorio de generateQuoteCode()
 * (TODO(Fase 1), ARCHITECTURE.md §12). Una fila por (organización, año);
 * `lastValue` se incrementa con un UPSERT atómico (`onConflictDoUpdate` +
 * `lastValue + 1` en el mismo statement), así que dos cotizaciones creadas
 * al mismo tiempo nunca repiten número — no hace falta un `SELECT ... FOR
 * UPDATE` separado.
 */
export const quoteCodeSequences = pgTable(
  "quote_code_sequences",
  {
    id: id(),
    organizationId: organizationId(),
    year: integer("year").notNull(),
    lastValue: integer("last_value").notNull().default(0),
  },
  (t) => [uniqueIndex("quote_code_sequences_org_year_idx").on(t.organizationId, t.year)],
);

/** 🏢 Riesgo 1 a 4 por cotización — vehículo o grupo de salud (RIESGO 1..4 del Excel). */
export const quoteRisks = pgTable("quote_risks", {
  id: id(),
  organizationId: organizationId(),
  quoteId: uuid("quote_id")
    .notNull()
    .references(() => quotes.id),
  riskNumber: integer("risk_number").notNull(), // 1..4
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),
  insuredGroupId: uuid("insured_group_id").references(() => insuredGroups.id),
  insuredValueCents: bigint("insured_value_cents", { mode: "number" }),
  extrasValueCents: bigint("extras_value_cents", { mode: "number" }).default(0),
});

/**
 * 🏢 Una oferta por aseguradora. Los campos de impuestos son literales del
 * Excel (SB 3.5%, seguro campesino 0.5%, IVA 15% — ver EXCEL-AUDIT.md §2.4).
 */
export const quoteOptions = pgTable("quote_options", {
  id: id(),
  organizationId: organizationId(),
  quoteRiskId: uuid("quote_risk_id")
    .notNull()
    .references(() => quoteRisks.id),
  insurerId: uuid("insurer_id")
    .notNull()
    .references(() => insurers.id),
  modality: modalityEnum("modality").notNull().default("ANUAL"),
  // Solo cuando modality = POR_KM — uno de KM_BRACKETS (900|1500|3000|5000|7500|10000),
  // ver domains/quoting/services/km.constants.ts. Nulo en modalidad ANUAL.
  kmBracket: integer("km_bracket"),
  // Solo branch = SALUD — una aseguradora puede ofrecer varios planes (BMI:
  // Sigma/Innova/GMM). Nulo en Autos, donde insurerId ya alcanza para
  // identificar la fila.
  planCode: text("plan_code"),
  netPremiumCents: bigint("net_premium_cents", { mode: "number" }),
  superBancosCents: bigint("super_bancos_cents", { mode: "number" }), // 3.50%
  campesinoCents: bigint("campesino_cents", { mode: "number" }), // 0.50%
  emissionFeeCents: bigint("emission_fee_cents", { mode: "number" }),
  ivaCents: bigint("iva_cents", { mode: "number" }), // 15%
  totalPremiumCents: bigint("total_premium_cents", { mode: "number" }),
  ratePercentApplied: numeric("rate_percent_applied", { precision: 7, scale: 5 }),
  source: quoteSourceEnum("source").notNull().default("MANUAL"),
  rawResponse: jsonb("raw_response"), // respuesta cruda de API, cuando aplique (Fase 4)
  quotedAt: timestamp("quoted_at", { withTimezone: true }).notNull().defaultNow(),
  isRecommended: boolean("is_recommended").notNull().default(false),
  // Salud — "Mostrar" del plan en OFERTA AM (macros *_MOSTRAR_OCULTAR_*); arranca oculto como en el Excel.
  includedInOffer: boolean("included_in_offer").notNull().default(false),
  // Salud — prima de cada asegurado del grupo { [insuredMemberId]: cents } (OFERTA AM filas 56-61).
  memberPremiums: jsonb("member_premiums").$type<Record<string, number>>(),
});

/**
 * 🏢 Configuración de la oferta por aseguradora (hoja DATOS OFERTA del
 * Excel): mostrar/ocultar, todo riesgo vs. solo pérdida total, amparo, RC,
 * GM y deducibles. Aplica a todos los riesgos de la cotización, igual que en
 * el Excel. `coverageSnapshot` congela las coberturas fijas del perfil al
 * crear la cotización, para que una oferta enviada siga siendo reproducible.
 */
export const quoteInsurerSettings = pgTable(
  "quote_insurer_settings",
  {
    id: id(),
    organizationId: organizationId(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id),
    insurerId: uuid("insurer_id")
      .notNull()
      .references(() => insurers.id),
    included: boolean("included").notNull().default(true),
    // No un simple toggle: lo pone/quita solo el sync service de la
    // aseguradora correspondiente (ej. `equisuizaQuoteSyncService`) cuando
    // "Obtener planes" no pudo cotizar TODOS los riesgos de la cotización —
    // lista negra, semáforo de riesgo, tipo de vehículo no permitido, etc.
    // El agente no puede marcar "Mostrar en oferta" mientras esté en `true`
    // (bloqueado también server-side en `saveConfiguration`) — evita mostrar
    // una columna con precios a medias o con mensajes de error al cliente.
    apiBlocked: boolean("api_blocked").notNull().default(false),
    apiBlockReason: text("api_block_reason"),
    coverageType: autoCoverageTypeEnum("coverage_type").notNull().default("TODO_RIESGO"),
    amparoPatrimonial: boolean("amparo_patrimonial").notNull(),
    rcAmountCents: bigint("rc_amount_cents", { mode: "number" }),
    gmAmountCents: bigint("gm_amount_cents", { mode: "number" }),
    partialDeductible: text("partial_deductible"),
    totalLossDeductible: text("total_loss_deductible"),
    coverageSnapshot: jsonb("coverage_snapshot").notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("quote_insurer_settings_quote_insurer_idx").on(t.quoteId, t.insurerId)],
);

/**
 * 🏢 Snapshot inmutable de la cobertura al momento de cotizar — regla clave
 * de ARCHITECTURE.md §4.2: si la aseguradora cambia condiciones mañana, la
 * oferta ya enviada sigue siendo reproducible tal cual se emitió.
 */
export const quoteOptionCoverages = pgTable(
  "quote_option_coverages",
  {
    id: id(),
    organizationId: organizationId(),
    quoteOptionId: uuid("quote_option_id")
      .notNull()
      .references(() => quoteOptions.id),
    coverageId: uuid("coverage_id")
      .notNull()
      .references(() => coverages.id),
    granted: boolean("granted").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }),
    textValue: text("text_value"),
  },
  (t) => [uniqueIndex("quote_option_coverages_option_coverage_idx").on(t.quoteOptionId, t.coverageId)],
);

/** 🏢 Contado o tarjeta a 6/9/12 meses, con o sin interés. */
export const paymentOptions = pgTable("payment_options", {
  id: id(),
  organizationId: organizationId(),
  quoteOptionId: uuid("quote_option_id")
    .notNull()
    .references(() => quoteOptions.id),
  method: paymentMethodEnum("method").notNull(),
  installments: integer("installments"), // 6 | 9 | 12
  hasInterest: boolean("has_interest").notNull().default(false),
  installmentAmountCents: bigint("installment_amount_cents", { mode: "number" }),
});
