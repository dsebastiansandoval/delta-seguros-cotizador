"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { fetchAigQuote, fetchAtlantidaQuote, fetchEquisuizaQuote, fetchGeneraliQuote, previewKmRate, saveOfferConfiguration } from "@/actions/offer.actions";
import type { ActionResult } from "@/actions/quote.actions";
import type { ConfigurationColumn, OfferConfiguration } from "@/domains/quoting/offer/offer.service";
import { KM_BRACKETS, KM_BRACKET_LABELS } from "@/domains/quoting/constants";
import { agentFacingMessage } from "@/domains/quoting/services/insurer-error-message";
import { centsToDollars, dollarsToCents, formatUSD } from "@/domains/shared/money";

const cellInput = "w-full rounded-md border border-border bg-surface px-2 py-1 text-xs";
const labelCell = "sticky left-0 z-10 bg-surface px-3 py-2 text-xs font-semibold text-muted whitespace-nowrap";

function formatRatePercent(rate: number) {
  return `${(rate * 100).toFixed(2)}%`;
}

function formatRate(rate: string | null) {
  return rate == null ? "" : formatRatePercent(Number(rate));
}

function dollars(cents: number | null) {
  return cents == null ? "" : String(centsToDollars(cents));
}

/**
 * Prima neta anual: la tasa es prima neta / VA, sin derechos de emisión ni
 * impuestos de por medio (esos sí requieren el cálculo de premium.calculator.ts
 * y no se reimplementan aquí). Por eso se puede mostrar al instante mientras
 * se digita, sin esperar a guardar.
 */
function ManualPremiumInput({
  name,
  defaultCents,
  valueCents,
  savedRate,
  onChange,
}: {
  name: string;
  defaultCents: number | null;
  valueCents: number;
  savedRate: string | null;
  onChange: () => void;
}) {
  const [liveRate, setLiveRate] = useState<number | null>(null);

  return (
    <>
      <input
        name={name}
        type="number"
        step="0.01"
        min="0"
        defaultValue={dollars(defaultCents)}
        placeholder="Prima neta USD"
        onChange={(e) => {
          if (e.target.value) onChange();
          const dollarsValue = Number(e.target.value);
          setLiveRate(e.target.value && Number.isFinite(dollarsValue) && valueCents > 0 ? dollarsToCents(dollarsValue) / valueCents : null);
        }}
        className={`${cellInput} text-right`}
      />
      {(liveRate != null || savedRate) && (
        <span className="mt-1 block text-center text-muted">
          Tasa {liveRate != null ? formatRatePercent(liveRate) : formatRate(savedRate)}
        </span>
      )}
    </>
  );
}

/**
 * Prima total del portal (Auto x Km): la tasa necesita despejar la neta de
 * la total (`premiumFromTotal`, con impuestos y derechos de emisión), así
 * que no se puede calcular en el navegador como en la grilla anual — se le
 * pide al servidor (`previewKmRate`) con un debounce de 400ms mientras se
 * digita, en vez de solo al guardar.
 */
function KmPremiumInput({
  name,
  defaultCents,
  valueCents,
  savedRate,
}: {
  name: string;
  defaultCents: number | null;
  valueCents: number;
  savedRate: string | null;
}) {
  const [liveRate, setLiveRate] = useState<string | null | undefined>(undefined);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timeoutRef.current), []);

  return (
    <>
      <input
        name={name}
        type="number"
        step="0.01"
        min="0"
        defaultValue={dollars(defaultCents)}
        placeholder="Prima total USD"
        onChange={(e) => {
          const dollarsValue = Number(e.target.value);
          clearTimeout(timeoutRef.current);
          if (!e.target.value || !Number.isFinite(dollarsValue)) {
            setLiveRate(undefined);
            return;
          }
          timeoutRef.current = setTimeout(() => {
            previewKmRate(dollarsValue, valueCents).then(setLiveRate);
          }, 400);
        }}
        className={`${cellInput} text-right`}
      />
      {(liveRate !== undefined || savedRate) && (
        <span className="mt-1 block text-center text-muted">
          Tasa {liveRate !== undefined ? formatRate(liveRate) : formatRate(savedRate)}
        </span>
      )}
    </>
  );
}

type ApiSyncResult = {
  anyQuoted: boolean;
  risks: Array<{ riskNumber: number; status: "NOT_CONFIGURED" | "INELIGIBLE" | "ERROR" | "QUOTED"; message?: string }>;
};
type ApiSyncAction = (prevState: ActionResult<ApiSyncResult> | null, formData: FormData) => Promise<ActionResult<ApiSyncResult>>;

/** Aseguradoras que cotizan solas por API — ver API_QUOTE_CODES en offer.service.ts. */
const API_FETCH_ACTIONS: Record<string, { action: ApiSyncAction; label: string }> = {
  AIG: { action: fetchAigQuote, label: "Obtener planes AIG" },
  SESA: { action: fetchEquisuizaQuote, label: "Obtener planes Equisuiza" },
  GENERALI: { action: fetchGeneraliQuote, label: "Obtener planes Generali" },
  ATLANTIDA: { action: fetchAtlantidaQuote, label: "Obtener planes Atlántida" },
};

/**
 * Botón "Obtener planes <aseguradora>" — cotiza por API todos los riesgos de
 * la cotización y guarda de una vez las primas que la aseguradora devuelva
 * (no pasa por "Guardar": la acción ya persiste con
 * `comparisonService.setManualPremium` y `revalidatePath`, así que el resto
 * de la grilla recibe los valores nuevos al re-renderizar).
 */
/**
 * El resultado de "Obtener planes" ya no se queda fijo bajo el botón —
 * aparece como una notificación flotante (pedido del equipo, reunión
 * 2026-12-11) que se cierra sola a los pocos segundos, para no dejar un
 * bloque de error permanente en la grilla (la columna igual queda oculta de
 * la comparativa del cliente vía `apiBlocked`/`included`, ver offer.service.ts).
 */
function ApiFetchButton({ quoteId, code, label }: { quoteId: string; code: string; label?: string }) {
  const config = API_FETCH_ACTIONS[code];
  const buttonLabel = label ?? config.label;
  const [state, dispatch, pending] = useActionState<ActionResult<ApiSyncResult> | null, FormData>(config.action, null);
  const [toastVisible, setToastVisible] = useState(false);
  // "Ajustar estado durante el render" (no en un efecto) cuando `state`
  // cambia — evita el aviso de react-hooks sobre setState síncrono dentro
  // de un efecto; el efecto de abajo solo se encarga del auto-cierre.
  const [lastSeenState, setLastSeenState] = useState(state);
  if (state !== lastSeenState) {
    setLastSeenState(state);
    setToastVisible(true);
  }

  useEffect(() => {
    if (!toastVisible) return;
    const timer = setTimeout(() => setToastVisible(false), 6000);
    return () => clearTimeout(timer);
  }, [toastVisible]);

  function handleClick() {
    const formData = new FormData();
    formData.set("quoteId", quoteId);
    startTransition(() => dispatch(formData));
  }

  return (
    <div className="relative mt-1 flex flex-col items-center gap-1 normal-case">
      <button
        type="button"
        onClick={handleClick}
        disabled={pending}
        className="flex items-center justify-center gap-1.5 rounded-md border border-border px-2 py-1 text-[11px] font-semibold disabled:opacity-60"
      >
        {pending && (
          <span
            aria-hidden
            className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent"
          />
        )}
        {pending ? "Cotizando…" : buttonLabel}
      </button>
      {state && (
        <div
          className={`absolute top-full left-1/2 z-30 mt-1 w-56 -translate-x-1/2 rounded-lg border border-border bg-surface p-2 text-left text-[10px] leading-tight shadow-lg transition-opacity duration-300 ${
            toastVisible ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          {state.ok === true ? (
            <ul>
              {state.value.risks.map((r) => (
                <li key={r.riskNumber} className={r.status === "QUOTED" ? "text-good" : "text-bad"}>
                  Riesgo {r.riskNumber}: {r.status === "QUOTED" ? "cotizado" : agentFacingMessage(code, r.status, r.message)}
                </li>
              ))}
            </ul>
          ) : (
            "form" in state.errors && <span className="text-bad">{state.errors.form[0]}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** Pantalla intermedia equivalente a la hoja DATOS OFERTA del Excel. */
export function OfferConfigurationForm({ config }: { config: OfferConfiguration }) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(saveOfferConfiguration, null);
  const isKm = config.quote.modality === "POR_KM";

  // Se envía a mano para que React no reinicie la grilla tras la acción (si hay un error, lo digitado se conserva).
  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const formData = new FormData(event.currentTarget, submitter);
    startTransition(() => formAction(formData));
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <input type="hidden" name="quoteId" value={config.quote.id} />
      {config.columns.map((c) => (
        <input key={c.insurerId} type="hidden" name="insurerId" value={c.insurerId} />
      ))}

      {isKm ? <KmGrid config={config} /> : <AnnualGrid config={config} />}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          name="intent"
          value="save"
          disabled={pending}
          className="rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-60"
        >
          Guardar
        </button>
        <button
          type="submit"
          name="intent"
          value="compare"
          disabled={pending}
          className="rounded-lg bg-delta-navy px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          {pending ? "Guardando…" : "Ver comparativa →"}
        </button>
        {state?.ok === true && <span className="text-sm font-semibold text-good">Guardado.</span>}
        {state?.ok === false && "form" in state.errors && (
          <span className="text-sm text-bad">{state.errors.form[0]}</span>
        )}
      </div>
    </form>
  );
}

function AnnualGrid({ config }: { config: OfferConfiguration }) {
  const [included, setIncluded] = useState(
    () => new Map(config.columns.map((c) => [c.insurerId, c.settings.included])),
  );
  const show = (insurerId: string) =>
    setIncluded((prev) => (prev.get(insurerId) ? prev : new Map(prev).set(insurerId, true)));

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
      <table className="text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className={labelCell} />
            {config.columns.map((c) => {
              // Mismo valor efectivo que pinta el checkbox de abajo (forzado
              // a apagado si está bloqueado) — el botón "Obtener planes" solo
              // tiene sentido si la aseguradora ya está marcada para mostrarse.
              const effectiveIncluded = c.settings.apiBlocked ? false : (included.get(c.insurerId) ?? false);
              return (
                <th key={c.insurerId} className="min-w-44 px-3 py-2 text-center text-xs font-bold uppercase tracking-wide">
                  {c.name}
                  {c.isApiQuotable && effectiveIncluded && <ApiFetchButton quoteId={config.quote.id} code={c.code} />}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          <Row label="Mostrar en oferta">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2 text-center">
                <input
                  type="checkbox"
                  name={`included:${c.insurerId}`}
                  checked={c.settings.apiBlocked ? false : (included.get(c.insurerId) ?? false)}
                  disabled={c.settings.apiBlocked}
                  onChange={(e) => setIncluded((prev) => new Map(prev).set(c.insurerId, e.target.checked))}
                />
                {c.settings.apiBlocked && (
                  <div className="mt-1 flex flex-col items-center gap-1">
                    <div className="text-[10px] font-semibold text-bad">{c.settings.apiBlockReason ?? "No se pudo cotizar — bloqueado"}</div>
                    {/* Sin esto, un bloqueo (p.ej. catálogo de Equisuiza sin esa placa) quedaba
                        permanente: el checkbox deshabilitado nunca deja re-chequear la aseguradora,
                        así que no había forma de reintentar si el dato externo se corrige después. */}
                    {c.isApiQuotable && <ApiFetchButton quoteId={config.quote.id} code={c.code} label="Reintentar" />}
                  </div>
                )}
              </td>
            ))}
          </Row>
          <Row label="Tipo de cobertura">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2">
                <select name={`coverageType:${c.insurerId}`} defaultValue={c.settings.coverageType} className={cellInput}>
                  <option value="TODO_RIESGO">Todo riesgo</option>
                  <option value="SOLO_PERDIDA_TOTAL">Solo pérdida total</option>
                </select>
              </td>
            ))}
          </Row>
          <Row label="Amparo patrimonial">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2 text-center">
                <input type="checkbox" name={`amparo:${c.insurerId}`} defaultChecked={c.settings.amparoPatrimonial} />
              </td>
            ))}
          </Row>
          <Row label="Responsabilidad civil">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2">
                <AmountSelect name={`rc:${c.insurerId}`} options={c.options.rc} current={c.settings.rcAmountCents} />
              </td>
            ))}
          </Row>
          <Row label="Gastos médicos">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2">
                <AmountSelect name={`gm:${c.insurerId}`} options={c.options.gm} current={c.settings.gmAmountCents} />
              </td>
            ))}
          </Row>
          <Row label="Deducible pérdidas parciales">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2 align-top">
                <PartialDeductible column={c} />
              </td>
            ))}
          </Row>
          <Row label="Deducible pérdida total">
            {config.columns.map((c) => (
              <td key={c.insurerId} className="px-3 py-2 align-top">
                <TextSelect name={`totalLoss:${c.insurerId}`} options={c.options.totalLossDeductible} current={c.settings.totalLossDeductible} />
              </td>
            ))}
          </Row>

          {config.risks.map((risk) => (
            <Row
              key={risk.id}
              label={
                <>
                  Prima neta — Riesgo {risk.riskNumber}
                  <span className="block font-normal">{risk.label}</span>
                  <span className="block font-normal">
                    VA {formatUSD(risk.insuredValueCents + risk.extrasValueCents)}
                  </span>
                </>
              }
            >
              {config.columns.map((c) => {
                const premium = c.premiums.find((p) => p.riskId === risk.id);
                if (!premium) return <td key={c.insurerId} className="px-3 py-2 text-center text-xs text-muted">—</td>;
                if (c.isEngine) {
                  return (
                    <td key={c.insurerId} className="px-3 py-2 text-center text-xs">
                      {premium.netPremiumCents != null ? (
                        <>
                          <span className="font-semibold tabular-nums">{formatUSD(premium.netPremiumCents)}</span>
                          <span className="block text-muted">Tasa {formatRate(premium.ratePercentApplied)}</span>
                        </>
                      ) : (
                        <span className="text-muted">No cotiza</span>
                      )}
                    </td>
                  );
                }
                return (
                  <td key={c.insurerId} className="px-3 py-2 text-xs">
                    <input type="hidden" name="premiumOptionId" value={premium.quoteOptionId} />
                    <ManualPremiumInput
                      key={String(premium.netPremiumCents)}
                      name={`premium:${premium.quoteOptionId}`}
                      defaultCents={premium.netPremiumCents}
                      valueCents={risk.insuredValueCents + risk.extrasValueCents}
                      savedRate={premium.ratePercentApplied}
                      onChange={() => show(c.insurerId)}
                    />
                  </td>
                );
              })}
            </Row>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KmGrid({ config }: { config: OfferConfiguration }) {
  const column = config.columns[0];
  if (!column) {
    return <p className="text-sm text-muted">Ninguna aseguradora tiene habilitado Auto x Km.</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <input type="hidden" name={`included:${column.insurerId}`} value="on" />
      <div className="grid max-w-3xl grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2">
        <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
          <p className="text-sm font-bold">{column.name} — Auto x Km</p>
          {column.isApiQuotable && <ApiFetchButton quoteId={config.quote.id} code={column.code} />}
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          Responsabilidad civil
          <AmountSelect name={`rc:${column.insurerId}`} options={column.options.rc} current={column.settings.rcAmountCents} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          Deducible pérdidas parciales
          <PartialDeductible column={column} />
        </label>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
        <table className="text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className={labelCell}>Prima total del portal</th>
              {KM_BRACKETS.map((km) => (
                <th key={km} className="min-w-36 px-3 py-2 text-center text-xs font-bold">
                  {KM_BRACKET_LABELS[km]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {config.risks.map((risk) => (
              <Row key={risk.id} label={`Riesgo ${risk.riskNumber} — ${risk.label}`}>
                {KM_BRACKETS.map((km) => {
                  const premium = column.premiums.find((p) => p.riskId === risk.id && p.kmBracket === km);
                  if (!premium) return <td key={km} className="px-3 py-2 text-center text-muted">—</td>;
                  const valueCents = risk.insuredValueCents + risk.extrasValueCents;
                  return (
                    <td key={km} className="px-3 py-2 text-xs">
                      <input type="hidden" name="premiumOptionId" value={premium.quoteOptionId} />
                      <KmPremiumInput
                        key={String(premium.totalPremiumCents)}
                        name={`premium:${premium.quoteOptionId}`}
                        defaultCents={premium.totalPremiumCents}
                        valueCents={valueCents}
                        savedRate={premium.ratePercentApplied}
                      />
                    </td>
                  );
                })}
              </Row>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <tr className="border-b border-border last:border-0">
      <th scope="row" className={`${labelCell} text-left align-top`}>
        {label}
      </th>
      {children}
    </tr>
  );
}

/** Monto fijo de la aseguradora, o selector si el Excel trae botones de opción para ella. */
function AmountSelect({ name, options, current }: { name: string; options?: number[]; current: number | null }) {
  if (!options?.length) {
    return <span className="block text-center text-xs tabular-nums">{current != null ? formatUSD(current) : "—"}</span>;
  }
  return (
    <select name={name} defaultValue={dollars(current)} className={cellInput}>
      {options.map((value) => (
        <option key={value} value={value}>
          {formatUSD(value * 100)}
        </option>
      ))}
    </select>
  );
}

function TextSelect({ name, options, current }: { name: string; options?: string[]; current: string | null }) {
  if (!options?.length) {
    return <p className="whitespace-pre-line text-[11px] leading-snug text-muted">{current ?? "—"}</p>;
  }
  return (
    <select name={name} defaultValue={current ?? undefined} className={cellInput}>
      {options.map((value) => (
        <option key={value} value={value}>
          {value.replace(/\n/g, " ")}
        </option>
      ))}
    </select>
  );
}

/** Deducible parcial: lista simple o armado en 3 partes (% VS, % VA, mínimo) como Sweaden/Alianza/Generali. */
function PartialDeductible({ column }: { column: ConfigurationColumn }) {
  const parts = column.options.partialDeductibleParts;
  const current = column.settings.partialDeductible ?? "";
  if (!parts) {
    return <TextSelect name={`partial:${column.insurerId}`} options={column.options.partialDeductible} current={current} />;
  }
  const vs = parts.vs.find((v) => current.startsWith(v)) ?? parts.vs[0];
  const rest = current.slice(vs.length);
  const va = parts.va.find((v) => rest.startsWith(v)) ?? parts.va[0];
  const min = parts.min.find((v) => rest.slice(va.length) === v) ?? parts.min[0];
  return (
    <div className="flex flex-col gap-1">
      {(
        [
          ["partialVs", parts.vs, vs],
          ["partialVa", parts.va, va],
          ["partialMin", parts.min, min],
        ] as const
      ).map(([field, values, selected]) => (
        <select key={field} name={`${field}:${column.insurerId}`} defaultValue={selected} className={cellInput}>
          {values.map((v) => (
            <option key={v} value={v}>
              {v.replace(/^\*\s*/, "").replace(/,\s*$/, "").replace(/,(?=\S)/g, ", ")}
            </option>
          ))}
        </select>
      ))}
    </div>
  );
}
