"use client";

import { useRef, useState } from "react";
import { PatioTuercaReferenceLink } from "@/components/shared/PatioTuercaReferenceLink";
import { usePlateLookup } from "@/components/shared/usePlateLookup";
import { useEquisuizaVehicleLookup } from "@/components/shared/useEquisuizaVehicleLookup";
import { useAigVehicleLookup } from "@/components/shared/useAigVehicleLookup";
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
  showEquisuizaLookup = false,
  showAigLookup = false,
}: {
  suffix: string;
  brands: string[];
  modelsByBrand: Record<string, string[]>;
  /** Solo se muestra si AIG participa en la cotización (lo exige para cotizar por API) — ver NuevaCotizacionForm. */
  showFuelType?: boolean;
  /** SESA participa — habilita el prellenado de catálogo por placa (ver useEquisuizaVehicleLookup.ts). */
  showEquisuizaLookup?: boolean;
  /** AIG participa — habilita la homologación de marca/modelo (ver useAigVehicleLookup.ts). */
  showAigLookup?: boolean;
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
    equisuizaCodMarca: string | null;
    equisuizaCodModeloBase: string | null;
    aigMarCodigoCore: number | null;
    aigModCodigoCore: number | null;
    aigCodTipoVehiculo: number | null;
    aigClase: string | null;
  };
}) {
  const brandRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const yearRef = useRef<HTMLInputElement>(null);
  const colorRef = useRef<HTMLInputElement>(null);
  const commercialValueRef = useRef<HTMLInputElement>(null);
  const bodyTypeRef = useRef<HTMLSelectElement>(null);
  const provinceRef = useRef<HTMLSelectElement>(null);
  const modelDatalistRef = useRef<HTMLDataListElement>(null);
  const modelListId = `model-suggestions-${suffix}`;
  const brandListId = `brand-suggestions-${suffix}`;
  const plateLookup = usePlateLookup({
    brandRef,
    modelRef,
    yearRef,
    colorRef,
    bodyTypeRef,
    provinceRef,
    onFound: () => aigVehicleLookup.onBlur(),
  });

  // Catálogo de Equisuiza/AIG — mismo patrón que Riesgo 1 en
  // NuevaCotizacionForm.tsx. Van como estado controlado, no ref+
  // defaultValue: React restaura el valor de un <input type="hidden"> no
  // controlado en el siguiente render (ver nota en
  // useEquisuizaVehicleLookup.ts).
  const [vehicleLocked, setVehicleLocked] = useState(
    Boolean(initialValue?.equisuizaCodMarca || initialValue?.aigMarCodigoCore),
  );
  const [equisuizaCodMarca, setEquisuizaCodMarca] = useState(initialValue?.equisuizaCodMarca ?? "");
  const [equisuizaCodModeloBase, setEquisuizaCodModeloBase] = useState(initialValue?.equisuizaCodModeloBase ?? "");
  const [aigMarCodigoCore, setAigMarCodigoCore] = useState(initialValue?.aigMarCodigoCore ?? "");
  const [aigModCodigoCore, setAigModCodigoCore] = useState(initialValue?.aigModCodigoCore ?? "");
  const [aigCodTipoVehiculo, setAigCodTipoVehiculo] = useState(initialValue?.aigCodTipoVehiculo ?? "");
  const [aigClase, setAigClase] = useState(initialValue?.aigClase ?? "");

  const equisuizaVehicleLookup = useEquisuizaVehicleLookup({
    enabled: showEquisuizaLookup,
    brandRef,
    modelRef,
    yearRef,
    colorRef,
    commercialValueRef,
    onResolved: (codes) => {
      setEquisuizaCodMarca(codes.codMarca);
      setEquisuizaCodModeloBase(codes.codModeloBase);
      setVehicleLocked(true);
      aigVehicleLookup.onBlur();
    },
  });
  const aigVehicleLookup = useAigVehicleLookup({
    enabled: showAigLookup,
    brandRef,
    modelRef,
    onResolved: (match) => {
      setAigMarCodigoCore(match.marCodigoCore);
      setAigModCodigoCore(match.modCodigoCore);
      setAigCodTipoVehiculo(match.modCodTipoVehiculo);
      setAigClase(match.clase);
      setVehicleLocked(true);
    },
  });

  function correctVehicle() {
    setVehicleLocked(false);
    equisuizaVehicleLookup.reset();
    aigVehicleLookup.reset();
    setEquisuizaCodMarca("");
    setEquisuizaCodModeloBase("");
    setAigMarCodigoCore("");
    setAigModCodigoCore("");
    setAigCodTipoVehiculo("");
    setAigClase("");
  }

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <label className="flex flex-col gap-1 text-sm">
        Placa
        <input
          name={`plate${suffix}`}
          defaultValue={initialValue?.plate ?? ""}
          placeholder="PBX-1234"
          onBlur={(e) => {
            plateLookup.onBlur(e);
            equisuizaVehicleLookup.onBlur(e);
          }}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
        {plateLookup.pending && <p className="text-xs text-muted">Buscando…</p>}
        {plateLookup.message && (
          <p className={`text-xs ${plateLookup.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
            {plateLookup.message.text}
          </p>
        )}
        {equisuizaVehicleLookup.message && (
          <p className={`text-xs ${equisuizaVehicleLookup.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
            {equisuizaVehicleLookup.message.text}
          </p>
        )}
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Marca
        <input
          ref={brandRef}
          name={`brand${suffix}`}
          list={brandListId}
          readOnly={vehicleLocked}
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
          onBlur={aigVehicleLookup.onBlur}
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
          readOnly={vehicleLocked}
          defaultValue={initialValue?.model ?? ""}
          placeholder="Escribe o elige de la lista al seleccionar marca"
          onBlur={aigVehicleLookup.onBlur}
          className="rounded-lg border border-border bg-background px-3 py-2"
        />
        <datalist ref={modelDatalistRef} id={modelListId} />
        {vehicleLocked && (
          <button type="button" onClick={correctVehicle} className="self-start text-xs text-link underline">
            Marca/Modelo confirmados — Clic para modificar
          </button>
        )}
        {aigVehicleLookup.message && (
          <p className={`text-xs ${aigVehicleLookup.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
            {aigVehicleLookup.message.text}
          </p>
        )}
        <input type="hidden" name={`equisuizaCodMarca${suffix}`} value={equisuizaCodMarca} readOnly />
        <input type="hidden" name={`equisuizaCodModeloBase${suffix}`} value={equisuizaCodModeloBase} readOnly />
        <input type="hidden" name={`aigMarCodigoCore${suffix}`} value={aigMarCodigoCore} readOnly />
        <input type="hidden" name={`aigModCodigoCore${suffix}`} value={aigModCodigoCore} readOnly />
        <input type="hidden" name={`aigCodTipoVehiculo${suffix}`} value={aigCodTipoVehiculo} readOnly />
        <input type="hidden" name={`aigClase${suffix}`} value={aigClase} readOnly />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Año
        <input
          ref={yearRef}
          name={`year${suffix}`}
          type="number"
          readOnly={vehicleLocked}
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

      <VehicleColorPicker name={`color${suffix}`} initialValue={initialValue?.color} colorRef={colorRef} disabled={vehicleLocked} />

      <label className="flex flex-col gap-1 text-sm">
        Valor comercial (USD)
        <input
          ref={commercialValueRef}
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
