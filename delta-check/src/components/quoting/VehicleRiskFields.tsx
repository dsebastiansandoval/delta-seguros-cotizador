"use client";

import { useRef } from "react";
import { PatioTuercaReferenceLink } from "@/components/shared/PatioTuercaReferenceLink";
import { usePlateLookup } from "@/components/shared/usePlateLookup";
import { VehicleColorPicker } from "@/components/shared/VehicleColorPicker";
import { ECUADOR_PROVINCES } from "@/domains/lookup/cedula.validator";
import { VEHICLE_TYPE_OPTIONS } from "@/domains/catalog/vehicle-types";
import { FUEL_TYPE_OPTIONS } from "@/domains/catalog/fuel-types";

/**
 * Los campos de un vehículo (Riesgo N, EXCEL-AUDIT.md §5) — se repite una
 * vez por cada riesgo que el agente agregue (hasta 4, como el Excel).
 * Cada instancia es dueña de sus propios refs de marca/modelo/datalist —
 * a diferencia del Riesgo 1 (que vive directo en NuevaCotizacionForm
 * porque "Buscar cotización anterior" necesita escribirle desde afuera),
 * un Riesgo 2/3/4 nunca se precarga de una cotización anterior, así que
 * no hace falta exponer sus refs hacia el padre.
 */
export function VehicleRiskFields({
  suffix,
  brands,
  modelsByBrand,
  initialValue,
  showFuelType = true,
}: {
  suffix: string;
  brands: string[];
  modelsByBrand: Record<string, string[]>;
  /** Solo se muestra si AIG participa en la cotización (lo exige para cotizar por API) — ver NuevaCotizacionForm. */
  showFuelType?: boolean;
  /** Precarga al editar una cotización ya creada — ver NuevaCotizacionForm. */
  initialValue?: {
    plate: string;
    brand: string;
    model: string;
    year: number;
    vehicleType: "HATCHBACK" | "SEDAN" | "COUPE" | "STATION_WAGON" | "PICKUP" | "JEEP" | null;
    fuelType: "GASOLINA" | "DIESEL" | "HIBRIDO" | "ELECTRICO" | null;
    color: string | null;
    commercialValueDollars: number;
    extrasValueDollars: number;
    hasTracker: boolean;
    city: string | null;
    province: string | null;
  };
}) {
  const brandRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const yearRef = useRef<HTMLInputElement>(null);
  const colorRef = useRef<HTMLInputElement>(null);
  const bodyTypeRef = useRef<HTMLSelectElement>(null);
  const provinceRef = useRef<HTMLSelectElement>(null);
  const modelDatalistRef = useRef<HTMLDataListElement>(null);
  const modelListId = `model-suggestions-${suffix}`;
  const brandListId = `brand-suggestions-${suffix}`;
  const plateLookup = usePlateLookup({ brandRef, modelRef, yearRef, colorRef, bodyTypeRef, provinceRef });

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <label className="flex flex-col gap-1 text-sm">
        Placa
        <input
          name={`plate${suffix}`}
          defaultValue={initialValue?.plate ?? ""}
          placeholder="PBX-1234"
          onBlur={plateLookup.onBlur}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
        {plateLookup.pending && <p className="text-xs text-muted">Buscando…</p>}
        {plateLookup.message && (
          <p className={`text-xs ${plateLookup.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
            {plateLookup.message.text}
          </p>
        )}
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Marca
        <input
          ref={brandRef}
          name={`brand${suffix}`}
          list={brandListId}
          defaultValue={initialValue?.brand ?? ""}
          placeholder="Escribe o elige de la lista"
          autoComplete="off"
          onChange={(e) => {
            if (modelDatalistRef.current) {
              modelDatalistRef.current.replaceChildren(
                ...(modelsByBrand[e.target.value] ?? []).map((model) => {
                  const option = document.createElement("option");
                  option.value = model;
                  return option;
                }),
              );
            }
          }}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
        <datalist id={brandListId}>
          {brands.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Modelo
        <input
          ref={modelRef}
          name={`model${suffix}`}
          list={modelListId}
          defaultValue={initialValue?.model ?? ""}
          placeholder="Escribe o elige de la lista al seleccionar marca"
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
        <datalist ref={modelDatalistRef} id={modelListId} />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Año
        <input
          ref={yearRef}
          name={`year${suffix}`}
          type="number"
          defaultValue={initialValue?.year ?? new Date().getFullYear()}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Tipo
        <select
          ref={bodyTypeRef}
          name={`vehicleType${suffix}`}
          defaultValue={initialValue?.vehicleType ?? "SEDAN"}
          className="rounded-lg border border-border bg-background px-3 py-2"
        >
          {VEHICLE_TYPE_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>

      {showFuelType && (
        <label className="flex flex-col gap-1 text-sm">
          Combustible
          <select
            name={`fuelType${suffix}`}
            defaultValue={initialValue?.fuelType ?? "GASOLINA"}
            className="rounded-lg border border-border bg-background px-3 py-2"
          >
            {FUEL_TYPE_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}

      <VehicleColorPicker name={`color${suffix}`} initialValue={initialValue?.color} colorRef={colorRef} />

      <label className="flex flex-col gap-1 text-sm">
        Valor comercial (USD)
        <input
          name={`commercialValueDollars${suffix}`}
          type="number"
          step="0.01"
          defaultValue={initialValue?.commercialValueDollars ?? undefined}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
      </label>

      <div className="flex items-end">
        <PatioTuercaReferenceLink brandRef={brandRef} modelRef={modelRef} yearRef={yearRef} modelsByBrand={modelsByBrand} />
      </div>

      <label className="flex flex-col gap-1 text-sm">
        Extras (USD)
        <input
          name={`extrasValueDollars${suffix}`}
          type="number"
          step="0.01"
          defaultValue={initialValue?.extrasValueDollars ?? 0}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Provincia
        <select
          ref={provinceRef}
          name={`province${suffix}`}
          defaultValue={initialValue?.province ?? ""}
          className="rounded-lg border border-border bg-background px-3 py-2"
        >
          <option value="">Selecciona una provincia</option>
          {ECUADOR_PROVINCES.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Ciudad
        <input
          name={`city${suffix}`}
          defaultValue={initialValue?.city ?? ""}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
      </label>

      <label className="col-span-full flex items-center gap-2 text-sm">
        <input name={`hasTracker${suffix}`} type="checkbox" value="true" defaultChecked={initialValue?.hasTracker ?? false} />
        Tiene dispositivo de rastreo
      </label>
    </div>
  );
}
