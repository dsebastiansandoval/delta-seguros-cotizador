"use client";

import { useActionState, useRef, useState, type RefObject } from "react";
import { createAutoQuote, saveAutoQuoteDraft, updateAutoQuote, type ActionResult } from "@/actions/quote.actions";
import { useDocumentLookup } from "@/components/shared/useDocumentLookup";
import { useGenderSuggestion } from "@/components/shared/useGenderSuggestion";
import { usePlateLookup } from "@/components/shared/usePlateLookup";
import { useEquisuizaVehicleLookup } from "@/components/shared/useEquisuizaVehicleLookup";
import { useAigVehicleLookup } from "@/components/shared/useAigVehicleLookup";
import { useEquisuizaClientLookup } from "@/components/shared/useEquisuizaClientLookup";
import { useForcedDefaultValue } from "@/components/shared/useForcedDefaultValue";
import { PatioTuercaReferenceLink } from "@/components/shared/PatioTuercaReferenceLink";
import { RenewalLookupButton } from "@/components/shared/RenewalLookupButton";
import { VehicleColorPicker } from "@/components/shared/VehicleColorPicker";
import { VehicleRiskFields } from "@/components/quoting/VehicleRiskFields";
import { InsurerPicker } from "@/components/quoting/InsurerPicker";
import { ECUADOR_PROVINCES } from "@/domains/lookup/cedula.validator";
import { calculateAge } from "@/domains/shared/age";
import { VEHICLE_TYPE_OPTIONS } from "@/domains/catalog/vehicle-types";
import { FUEL_TYPE_OPTIONS } from "@/domains/catalog/fuel-types";

const initialState: ActionResult<{ quoteId: string }> | null = null;

function FieldError({ errors, name }: { errors: Extract<ActionResult, { ok: false }>["errors"] | undefined; name: string }) {
  if (!errors || "form" in errors) return null;
  const fieldErrors = errors[name];
  if (!fieldErrors?.length) return null;
  return <p className="text-xs text-red-600">{fieldErrors[0]}</p>;
}

/** Precarga para corregir una cotización ya creada (getAutoQuoteForEdit) — ver quote.actions.ts. */
export type EditAutoQuoteData = {
  quoteId: string;
  client: {
    personType: "NATURAL" | "JURIDICA";
    documentType: "CEDULA" | "RUC" | "PASAPORTE";
    documentNumber: string;
    firstName: string | null;
    lastName: string | null;
    businessName: string | null;
    birthDate: string | null;
    maritalStatus: string | null;
    gender: string | null;
    city: string | null;
    address: string | null;
    equisuizaCodEstadoCivil: number | null;
    vendor: string | null;
  };
  modality: "ANUAL" | "POR_KM";
  operationType: "NUEVA" | "RENOVACION";
  previousInsurerId: string | null;
  previousPolicyNumber: string | null;
  previousStartDate: string | null;
  previousExpiryDate: string | null;
  previousPremiumDollars: number | null;
  risks: Array<{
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
    equisuizaCodTipo: string | null;
    equisuizaPrecioPromedioCents: number | null;
    aigMarCodigoCore: number | null;
    aigModCodigoCore: number | null;
    aigCodTipoVehiculo: number | null;
    aigClase: string | null;
  }>;
};

export function NuevaCotizacionForm({
  brands,
  modelsByBrand,
  vendors,
  currentVendor,
  vendorMode,
  insurers,
  editQuote,
}: {
  brands: string[];
  /** Modelo en cascada según la marca — ver ModeloDatalist más abajo. */
  modelsByBrand: Record<string, string[]>;
  /** Usuarios activos que ven este ramo — ver listQuoteVendors(). */
  vendors: string[];
  /** Nombre del usuario logueado — precarga el campo Vendedor siempre, sea cual sea el modo. */
  currentVendor: string;
  /**
   * "free": ADMIN/SUPERVISOR escriben cualquier nombre. "select": Agente
   * elige de la lista completa, no puede agregar uno nuevo. "locked":
   * Freelance, fijo a su propio nombre — ver vendorMode() en rbac.service.ts.
   */
  vendorMode: "free" | "select" | "locked";
  /** Aseguradoras de Autos — selector de tarjetas al empezar, y "aseguradora anterior" en una renovación. */
  insurers: Array<{ id: string; code: string; name: string }>;
  /**
   * Si viene, el formulario corrige esta cotización en vez de crear una
   * nueva — mismo formulario, solo cambia la acción y los valores
   * iniciales, en cualquier estado (ver EditarPage y quote.actions.ts).
   */
  editQuote?: EditAutoQuoteData;
}) {
  const isEditing = Boolean(editQuote);
  const [state, formAction, pending] = useActionState(isEditing ? updateAutoQuote : createAutoQuote, initialState);
  const [draftState, draftAction, draftPending] = useActionState(saveAutoQuoteDraft, initialState);
  const documentNumberRef = useRef<HTMLInputElement>(null);
  const documentTypeRef = useRef<HTMLSelectElement>(null);
  const firstNameRef = useRef<HTMLInputElement>(null);
  const lastNameRef = useRef<HTMLInputElement>(null);
  const businessNameRef = useRef<HTMLInputElement>(null);
  const provinceRef = useRef<HTMLInputElement>(null);
  const genderRef = useRef<HTMLSelectElement>(null);
  const maritalStatusRef = useRef<HTMLSelectElement>(null);
  const clientCityRef = useRef<HTMLInputElement>(null);
  const clientAddressRef = useRef<HTMLInputElement>(null);
  const brandRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const modelDatalistRef = useRef<HTMLDataListElement>(null);
  const yearRef = useRef<HTMLInputElement>(null);
  const plateRef = useRef<HTMLInputElement>(null);
  const bodyTypeRef = useRef<HTMLSelectElement>(null);
  const colorRef = useRef<HTMLInputElement>(null);
  const commercialValueRef = useRef<HTMLInputElement>(null);
  const extrasValueRef = useRef<HTMLInputElement>(null);
  const hasTrackerRef = useRef<HTMLInputElement>(null);
  const cityRef = useRef<HTMLInputElement>(null);
  const vehicleProvinceRef = useRef<HTMLSelectElement>(null);
  const operationTypeRef = useRef<HTMLSelectElement>(null);
  /** Nunca se renderiza <input> y <select> a la vez (depende de vendorMode) — un solo ref alcanza. */
  const vendorRef = useRef<HTMLInputElement | HTMLSelectElement>(null);
  const previousInsurerIdRef = useRef<HTMLSelectElement>(null);
  const previousPolicyNumberRef = useRef<HTMLInputElement>(null);
  const previousStartDateRef = useRef<HTMLInputElement>(null);
  const previousExpiryDateRef = useRef<HTMLInputElement>(null);
  const previousPremiumRef = useRef<HTMLInputElement>(null);
  // Admin/Supervisor ven el <select> con todos los usuarios por defecto —
  // "+ Escribir otro nombre" lo cambia a un <input> libre, para los casos
  // en que el vendedor no es un usuario del sistema.
  const [vendorCustom, setVendorCustom] = useState(false);
  const [operationType, setOperationType] = useState<"NUEVA" | "RENOVACION">(editQuote?.operationType ?? "NUEVA");
  const [personType, setPersonType] = useState<"NATURAL" | "JURIDICA">(editQuote?.client.personType ?? "NATURAL");
  const [birthDate, setBirthDate] = useState(editQuote?.client.birthDate ?? "");
  const age = birthDate ? calculateAge(birthDate) : null;
  const documentLookup = useDocumentLookup({
    documentTypeRef,
    firstNameRef,
    lastNameRef,
    provinceRef,
    businessNameRef,
    // Sugerencia de EcuadorAPI al perder foco "Documento" — nunca pisa una
    // fecha que el usuario ya haya escrito a mano (o que venga de editar un
    // borrador): el callback usa la forma funcional de setBirthDate para no
    // depender de un valor de `birthDate` capturado en un render viejo.
    onBirthDate: (date) => setBirthDate((current) => current || date),
  });
  const genderSuggestion = useGenderSuggestion(genderRef);
  const plateLookup = usePlateLookup({
    brandRef,
    modelRef,
    yearRef,
    colorRef,
    bodyTypeRef,
    provinceRef: vehicleProvinceRef,
    // Equisuiza siempre manda sobre Ecuador/ANT, sin importar el orden de
    // respuesta — ver nota en usePlateLookup.ts.
    skipVehicleFields: () => vehicle1Locked,
    // EcuadorAPI también puede dejar Marca/Modelo listos para homologar
    // contra AIG sin que el agente llegue a tocar esos campos — ver
    // onFound en usePlateLookup.ts.
    onFound: () => aigVehicleLookup1.onBlur(),
  });

  // Riesgo 1 siempre existe; Riesgo 2/3/4 son bloques que el agente agrega
  // a mano — mismos radio buttons "RIESGO 1..4" del Excel (EXCEL-AUDIT.md
  // §5), acá como tabs. `riskCount` cuántos bloques existen, `activeTab`
  // cuál se ve — los que no están activos siguen montados (con `hidden`,
  // no desmontados) para no perder lo ya escrito ahí.
  const [riskCount, setRiskCount] = useState(editQuote?.risks.length ?? 1);
  const [activeTab, setActiveTab] = useState(1);

  // Combustible solo aplica si AIG participa (lo exige para cotizar por
  // API) — se deriva de qué tarjetas quedan marcadas en InsurerPicker, no
  // de un estado propio. Al editar no hay InsurerPicker (ver más abajo), así
  // que el campo se muestra siempre — no hay forma de saber desde acá si
  // AIG ya participaba.
  const [selectedInsurerIds, setSelectedInsurerIds] = useState<string[]>([]);
  const aigInsurerId = insurers.find((i) => i.code === "AIG")?.id;
  const showFuelType = isEditing || (aigInsurerId != null && selectedInsurerIds.includes(aigInsurerId));

  // Ciudad/dirección del cliente — los exige Equisuiza (aseg_ciudad/
  // aseg_direccion del paso de Antifraude) para cotizar por API. Mismo
  // criterio que showFuelType/AIG arriba: al editar no hay InsurerPicker
  // (no se sabe qué aseguradoras participan desde acá), así que se muestran
  // siempre para no esconder un dato ya guardado.
  const sesaInsurerId = insurers.find((i) => i.code === "SESA")?.id;
  const showClientLocationFields = isEditing || (sesaInsurerId != null && selectedInsurerIds.includes(sesaInsurerId));

  // Prellenado de catálogo (Riesgo 1) — reusa exactamente los mismos
  // flags de arriba (AIG/SESA participan). Van como estado controlado, no
  // ref+defaultValue: React restaura el valor de un <input type="hidden">
  // no controlado en el siguiente render (ver nota en
  // useEquisuizaVehicleLookup.ts). "Bloqueado" es local a esta pantalla: si
  // el agente ya tenía Marca/Modelo resueltos al cargar (edita una
  // cotización con catálogo cacheado), arranca bloqueado también —
  // "Corregir" lo libera y limpia la caché de los dos.
  const [vehicle1Locked, setVehicle1Locked] = useState(
    Boolean(editQuote?.risks[0]?.equisuizaCodMarca || editQuote?.risks[0]?.aigMarCodigoCore),
  );
  const [equisuizaCodMarca, setEquisuizaCodMarca] = useState(editQuote?.risks[0]?.equisuizaCodMarca ?? "");
  const [equisuizaCodModeloBase, setEquisuizaCodModeloBase] = useState(editQuote?.risks[0]?.equisuizaCodModeloBase ?? "");
  const [equisuizaCodTipo, setEquisuizaCodTipo] = useState(editQuote?.risks[0]?.equisuizaCodTipo ?? "");
  const [equisuizaPrecioPromedioCents, setEquisuizaPrecioPromedioCents] = useState<number | "">(
    editQuote?.risks[0]?.equisuizaPrecioPromedioCents ?? "",
  );
  const [commercialValueWarning, setCommercialValueWarning] = useState<string | null>(null);
  // Aviso temprano (no bloquea el submit, eso lo hace el adaptador
  // server-side): si SESA participa y ya se conoce el `preciopromedio` real
  // de Equisuiza, avisa si "Valor comercial" se sale del ±15% — ver nota en
  // equisuiza-eligibility.ts. Recibe `refCents` explícito (no el estado) para
  // poder llamarse justo después de `setEquisuizaPrecioPromedioCents`, antes
  // de que React vuelva a renderizar con el valor nuevo.
  function checkCommercialValueTolerance(dollarsText: string, refCents: number | "") {
    if (!showClientLocationFields || !refCents) {
      setCommercialValueWarning(null);
      return;
    }
    const dollars = Number(dollarsText);
    if (!Number.isFinite(dollars) || dollars <= 0) {
      setCommercialValueWarning(null);
      return;
    }
    const refDollars = refCents / 100;
    setCommercialValueWarning(
      dollars < refDollars * 0.85 || dollars > refDollars * 1.15
        ? `Fuera del ±15% del precio promedio de Equisuiza ($${refDollars.toLocaleString("en-US", { maximumFractionDigits: 0 })}) — podría no cotizar este riesgo`
        : null,
    );
  }
  const [aigMarCodigoCore, setAigMarCodigoCore] = useState(editQuote?.risks[0]?.aigMarCodigoCore ?? "");
  const [aigModCodigoCore, setAigModCodigoCore] = useState(editQuote?.risks[0]?.aigModCodigoCore ?? "");
  const [aigCodTipoVehiculo, setAigCodTipoVehiculo] = useState(editQuote?.risks[0]?.aigCodTipoVehiculo ?? "");
  const [aigClase, setAigClase] = useState(editQuote?.risks[0]?.aigClase ?? "");
  const [equisuizaCodEstadoCivil, setEquisuizaCodEstadoCivil] = useState(editQuote?.client.equisuizaCodEstadoCivil ?? "");

  const equisuizaVehicleLookup1 = useEquisuizaVehicleLookup({
    enabled: showClientLocationFields,
    brandRef,
    modelRef,
    yearRef,
    colorRef,
    commercialValueRef,
    // Igual que onFound de EcuadorAPI arriba: esto también llena Marca/
    // Modelo por ref, sin blur real — hay que empujar la homologación de
    // AIG a mano.
    onResolved: (codes) => {
      setEquisuizaCodMarca(codes.codMarca);
      setEquisuizaCodModeloBase(codes.codModeloBase);
      setEquisuizaCodTipo(codes.codTipo ?? "");
      setEquisuizaPrecioPromedioCents(codes.precioPromedioCents ?? "");
      setVehicle1Locked(true);
      aigVehicleLookup1.onBlur();
      // El agente puede haber escrito "Valor comercial" antes de que
      // Equisuiza resolviera la placa — revalida con el valor real.
      if (commercialValueRef.current) checkCommercialValueTolerance(commercialValueRef.current.value, codes.precioPromedioCents ?? "");
    },
  });
  const aigVehicleLookup1 = useAigVehicleLookup({
    enabled: showFuelType,
    brandRef,
    modelRef,
    onResolved: (match) => {
      setAigMarCodigoCore(match.marCodigoCore);
      setAigModCodigoCore(match.modCodigoCore);
      setAigCodTipoVehiculo(match.modCodTipoVehiculo);
      setAigClase(match.clase);
      setVehicle1Locked(true);
    },
  });
  // Identidad + ciudad/dirección del cliente, bloqueadas al confirmarse por
  // Equisuiza (pisa lo que haya puesto el SRI/EcuadorAPI a propósito —
  // cuando Equisuiza participa, su dato es el que se usa para cotizar con
  // ellos) — mismo criterio que Marca/Modelo del vehículo. Estado civil/
  // Género en cambio son solo SUGERENCIA (como ya hace useGenderSuggestion
  // con el nombre): se ofrecen sin pisar un valor que el agente ya eligió,
  // y sin bloquear el campo después.
  //
  // Los 6 van por useForcedDefaultValue, no por ref+.value= a secas:
  // probando en vivo, un re-render tardío del padre (ej. el lookup pago de
  // fecha de nacimiento de EcuadorAPI, que puede resolver bastante después)
  // puede hacer que React reaplique el defaultValue original de estos
  // campos y borre lo que Equisuiza ya había puesto.
  const [equisuizaClientInfoLocked, setEquisuizaClientInfoLocked] = useState(
    Boolean(editQuote?.client.city || editQuote?.client.address),
  );
  const firstNameField = useForcedDefaultValue(editQuote?.client.firstName ?? "");
  const lastNameField = useForcedDefaultValue(editQuote?.client.lastName ?? "");
  const clientCityField = useForcedDefaultValue(editQuote?.client.city ?? "");
  const clientAddressField = useForcedDefaultValue(editQuote?.client.address ?? "");
  const maritalStatusField = useForcedDefaultValue(editQuote?.client.maritalStatus ?? "");
  const genderField = useForcedDefaultValue(editQuote?.client.gender ?? "");
  const [maritalStatusSuggestedByEquisuiza, setMaritalStatusSuggestedByEquisuiza] = useState(false);
  const [genderSuggestedByEquisuiza, setGenderSuggestedByEquisuiza] = useState(false);
  const equisuizaClientLookup = useEquisuizaClientLookup({
    enabled: showClientLocationFields,
    documentTypeRef,
    onFound: (info) => {
      setEquisuizaCodEstadoCivil(info.codEstadoCivil);
      if (info.firstName || info.lastName || info.birthDate || info.city || info.address) {
        if (info.firstName) firstNameField.setValue(info.firstName);
        if (info.lastName) lastNameField.setValue(info.lastName);
        if (info.birthDate) setBirthDate(info.birthDate);
        if (info.city) clientCityField.setValue(info.city);
        if (info.address) clientAddressField.setValue(info.address);
        setEquisuizaClientInfoLocked(true);
      }
      if (info.maritalStatus && maritalStatusRef.current?.value === "") {
        maritalStatusField.setValue(info.maritalStatus);
        setMaritalStatusSuggestedByEquisuiza(true);
      }
      if (info.gender && genderRef.current?.value === "") {
        genderField.setValue(info.gender);
        setGenderSuggestedByEquisuiza(true);
      }
    },
  });

  function correctEquisuizaClientInfo() {
    setEquisuizaClientInfoLocked(false);
    firstNameField.setValue("");
    lastNameField.setValue("");
    setBirthDate("");
    clientCityField.setValue("");
    clientAddressField.setValue("");
  }

  function correctVehicle1() {
    setVehicle1Locked(false);
    equisuizaVehicleLookup1.reset();
    aigVehicleLookup1.reset();
    setEquisuizaCodMarca("");
    setEquisuizaCodModeloBase("");
    setEquisuizaCodTipo("");
    setEquisuizaPrecioPromedioCents("");
    setAigMarCodigoCore("");
    setAigModCodigoCore("");
    setAigCodTipoVehiculo("");
    setAigClase("");
  }

  // Elegir aseguradoras es su propio paso (pedido de David, nov-2026): se ve
  // solo eso, con "Siguiente" para pasar al resto del formulario — no todo
  // junto en una sola pantalla larga. Al editar no hay paso de aseguradoras
  // (ver InsurerPicker más abajo), así que arranca directo en "details".
  const [step, setStep] = useState<"insurers" | "details">(isEditing ? "details" : "insurers");

  const errors = state?.ok === false ? state.errors : undefined;
  const formError = draftState?.ok === false && "form" in draftState.errors ? draftState.errors.form[0] : undefined;

  return (
    <form action={formAction} className="flex flex-col gap-6">
      {isEditing && <input type="hidden" name="quoteId" value={editQuote!.quoteId} />}

      {/* Solo al crear — en edición, "Configurar oferta" sigue siendo donde se ajusta quién participa.
          Montado siempre (oculto con `hidden`, no desmontado) para que los checkboxes marcados
          sigan viajando en el FormData aunque el paso ya no esté a la vista. */}
      {!isEditing && (
        <div hidden={step !== "insurers"} className="flex flex-col gap-4">
          <InsurerPicker insurers={insurers} onSelectionChange={setSelectedInsurerIds} />
          <button
            type="button"
            onClick={() => setStep("details")}
            className="self-start rounded-lg bg-delta-navy px-5 py-2.5 text-sm font-semibold text-white"
          >
            Siguiente →
          </button>
        </div>
      )}

      <div hidden={!isEditing && step !== "details"} className="flex flex-col gap-6">
        {!isEditing && (
          <button
            type="button"
            onClick={() => setStep("insurers")}
            className="self-start text-sm text-link underline"
          >
            ← Volver a aseguradoras
          </button>
        )}

        {/* El usuario que carga la cotización (antes "Ejecutivo") viaja oculto — ver resolveExecutive() en rbac.service.ts. */}
        <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm">
          Vendedor
          {vendorMode === "locked" ? (
            <input
              name="vendor"
              defaultValue={currentVendor}
              readOnly
              className="rounded-lg border border-border bg-background px-3 py-2 text-muted"
            />
          ) : vendorMode === "free" && vendorCustom ? (
            <>
              <input
                ref={vendorRef as RefObject<HTMLInputElement>}
                name="vendor"
                defaultValue={editQuote?.client.vendor ?? currentVendor}
                placeholder="Escribe el nombre"
                autoComplete="off"
                className="rounded-lg border border-border bg-surface px-3 py-2"
              />
              <button
                type="button"
                onClick={() => setVendorCustom(false)}
                className="self-start text-xs text-link underline"
              >
                Volver a la lista
              </button>
            </>
          ) : (
            <select
              ref={vendorRef as RefObject<HTMLSelectElement>}
              name="vendor"
              defaultValue={editQuote?.client.vendor ?? currentVendor}
              onChange={(e) => {
                if (e.target.value === "__otro__") setVendorCustom(true);
              }}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            >
              {vendors.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
              {vendorMode === "free" && <option value="__otro__">+ Escribir otro nombre…</option>}
            </select>
          )}
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Tipo de póliza
          <select name="modality" defaultValue={editQuote?.modality ?? "ANUAL"} className="rounded-lg border border-border bg-surface px-3 py-2">
            <option value="ANUAL">Anual</option>
            <option value="POR_KM">Auto x Km</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Tipo de operación
          <select
            ref={operationTypeRef}
            name="operationType"
            value={operationType}
            onChange={(e) => setOperationType(e.target.value as "NUEVA" | "RENOVACION")}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          >
            <option value="NUEVA">Nueva</option>
            <option value="RENOVACION">Renovación</option>
          </select>
        </label>
      </fieldset>

      {/* DATOS VH en renovación: aseguradora, No. póliza, prima vencida e inicio/fin de vigencia.
          Siempre montado (oculto en NUEVA) para que "Buscar cotización anterior" pueda precargarlo. */}
      <fieldset className={`grid grid-cols-1 gap-4 sm:grid-cols-3 ${operationType === "RENOVACION" ? "" : "hidden"}`}>
        <legend className="col-span-full text-sm font-semibold">Póliza anterior</legend>
        <label className="flex flex-col gap-1 text-sm">
          Aseguradora
          <select
            ref={previousInsurerIdRef}
            name="previousInsurerId"
            defaultValue={editQuote?.previousInsurerId ?? ""}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          >
            <option value="">—</option>
            {insurers.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          No. póliza
          <input
            ref={previousPolicyNumberRef}
            name="previousPolicyNumber"
            defaultValue={editQuote?.previousPolicyNumber ?? ""}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Prima vencida (USD)
          <input
            ref={previousPremiumRef}
            name="previousPremiumDollars"
            type="number"
            step="0.01"
            min="0"
            defaultValue={editQuote?.previousPremiumDollars ?? undefined}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          />
          <FieldError errors={errors} name="previousPremiumDollars" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Inicio de vigencia
          <input
            ref={previousStartDateRef}
            name="previousStartDate"
            type="date"
            defaultValue={editQuote?.previousStartDate ?? ""}
            onChange={(e) => {
              const [y, m, d] = e.target.value.split("-");
              if (y && previousExpiryDateRef.current) previousExpiryDateRef.current.value = `${Number(y) + 1}-${m}-${d}`;
            }}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Fin de vigencia
          <input
            ref={previousExpiryDateRef}
            name="previousExpiryDate"
            type="date"
            defaultValue={editQuote?.previousExpiryDate ?? ""}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          />
          <FieldError errors={errors} name="previousExpiryDate" />
        </label>
      </fieldset>

      <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <legend className="col-span-full text-sm font-semibold">Cliente</legend>

        <label className="flex flex-col gap-1 text-sm">
          Tipo de persona
          <select
            name="personType"
            value={personType}
            onChange={(e) => setPersonType(e.target.value as "NATURAL" | "JURIDICA")}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          >
            <option value="NATURAL">Natural</option>
            <option value="JURIDICA">Jurídica</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Tipo de documento
          <select
            ref={documentTypeRef}
            name="documentType"
            defaultValue={editQuote?.client.documentType ?? "CEDULA"}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          >
            <option value="CEDULA">Cédula</option>
            <option value="RUC">RUC</option>
            <option value="PASAPORTE">Pasaporte</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Documento
          <input
            ref={documentNumberRef}
            name="documentNumber"
            required
            defaultValue={editQuote?.client.documentNumber ?? ""}
            onBlur={(e) => {
              documentLookup.onBlur(e);
              equisuizaClientLookup.onBlur(e);
            }}
            className="rounded-lg border border-border bg-surface px-3 py-2"
          />
          <input type="hidden" name="equisuizaCodEstadoCivil" value={equisuizaCodEstadoCivil} readOnly />
          <FieldError errors={errors} name="documentNumber" />
          {documentLookup.pending && <p className="text-xs text-muted">Buscando…</p>}
          {documentLookup.message && (
            <p className={`text-xs ${documentLookup.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
              {documentLookup.message.text}
            </p>
          )}
        </label>

        {personType === "NATURAL" ? (
          <>
            <label className="flex flex-col gap-1 text-sm">
              Nombres
              <input
                key={firstNameField.key}
                ref={firstNameRef}
                name="firstName"
                readOnly={equisuizaClientInfoLocked}
                defaultValue={firstNameField.defaultValue}
                onBlur={(e) => genderSuggestion.onFirstNameBlur(e.target.value)}
                className={`rounded-lg border border-border px-3 py-2 ${equisuizaClientInfoLocked ? "bg-background text-muted" : "bg-surface"}`}
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              Apellidos
              <input
                key={lastNameField.key}
                ref={lastNameRef}
                name="lastName"
                readOnly={equisuizaClientInfoLocked}
                defaultValue={lastNameField.defaultValue}
                className={`rounded-lg border border-border px-3 py-2 ${equisuizaClientInfoLocked ? "bg-background text-muted" : "bg-surface"}`}
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              Fecha de nacimiento
              <input
                name="birthDate"
                type="date"
                readOnly={equisuizaClientInfoLocked}
                value={birthDate}
                max={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setBirthDate(e.target.value)}
                className={`rounded-lg border border-border px-3 py-2 ${equisuizaClientInfoLocked ? "bg-background text-muted" : "bg-surface"}`}
              />
              {age != null && <p className="text-xs text-muted">Edad: {age} años</p>}
              <FieldError errors={errors} name="birthDate" />
            </label>
          </>
        ) : (
          <>
            {/* DATOS VH!C10/C14 en JURIDICA: un solo "NOMBRE:" (no Nombres+Apellidos) y
                "CONSTITUCION:" en vez de "NACIMIENTO:" — mismo campo birthDate del schema,
                reutilizado con otro significado (igual que la celda del Excel). */}
            <label className="flex flex-col gap-1 text-sm">
              Nombre
              <input
                ref={businessNameRef}
                name="businessName"
                defaultValue={editQuote?.client.businessName ?? ""}
                className="rounded-lg border border-border bg-surface px-3 py-2"
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              Fecha de constitución
              <input
                name="birthDate"
                type="date"
                value={birthDate}
                max={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setBirthDate(e.target.value)}
                className="rounded-lg border border-border bg-surface px-3 py-2"
              />
              <FieldError errors={errors} name="birthDate" />
            </label>
          </>
        )}

        {personType === "NATURAL" && (
          <label className="flex flex-col gap-1 text-sm">
            Estado civil
            <select
              key={maritalStatusField.key}
              ref={maritalStatusRef}
              name="maritalStatus"
              defaultValue={maritalStatusField.defaultValue}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            >
              <option value="">—</option>
              <option value="CASADO">Casado</option>
              <option value="DIVORCIADO">Divorciado</option>
              <option value="SOLTERO">Soltero</option>
              <option value="UNION_DE_HECHO">Unión de hecho</option>
              <option value="VIUDO">Viudo</option>
            </select>
            {maritalStatusSuggestedByEquisuiza && (
              <p className="text-xs text-muted">Sugerido por Equisuiza — puedes cambiarlo</p>
            )}
          </label>
        )}

        {personType === "NATURAL" && (
          <label className="flex flex-col gap-1 text-sm">
            Género
            <select
              key={genderField.key}
              ref={genderRef}
              name="gender"
              defaultValue={genderField.defaultValue}
              onChange={genderSuggestion.onGenderChange}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            >
              <option value="">—</option>
              <option value="FEMENINO">Femenino</option>
              <option value="MASCULINO">Masculino</option>
            </select>
            {genderSuggestion.suggested && <p className="text-xs text-muted">Sugerido según el nombre — puedes cambiarlo</p>}
            {genderSuggestedByEquisuiza && <p className="text-xs text-muted">Sugerido por Equisuiza — puedes cambiarlo</p>}
          </label>
        )}

        <label className="flex flex-col gap-1 text-sm">
          Provincia
          <input
            ref={provinceRef}
            readOnly
            placeholder="—"
            className="rounded-lg border border-border bg-surface px-3 py-2 text-muted"
          />
        </label>

        {showClientLocationFields && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              Ciudad del cliente
              <input
                key={clientCityField.key}
                ref={clientCityRef}
                name="city"
                readOnly={equisuizaClientInfoLocked}
                defaultValue={clientCityField.defaultValue}
                placeholder="Lo exige Equisuiza"
                className={`rounded-lg border border-border px-3 py-2 ${equisuizaClientInfoLocked ? "bg-background text-muted" : "bg-surface"}`}
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              Dirección del cliente
              <input
                key={clientAddressField.key}
                ref={clientAddressRef}
                name="address"
                readOnly={equisuizaClientInfoLocked}
                defaultValue={clientAddressField.defaultValue}
                placeholder="Lo exige Equisuiza"
                className={`rounded-lg border border-border px-3 py-2 ${equisuizaClientInfoLocked ? "bg-background text-muted" : "bg-surface"}`}
              />
              {equisuizaClientInfoLocked && (
                <button type="button" onClick={correctEquisuizaClientInfo} className="self-start text-xs text-link underline">
                  Información personal confirmada por Equisuiza — Clic para modificar
                </button>
              )}
            </label>
          </>
        )}

        <div className="flex items-end">
          <RenewalLookupButton
            documentNumberRef={documentNumberRef}
            plateRef={plateRef}
            brandRef={brandRef}
            modelRef={modelRef}
            yearRef={yearRef}
            bodyTypeRef={bodyTypeRef}
            colorRef={colorRef}
            commercialValueRef={commercialValueRef}
            extrasValueRef={extrasValueRef}
            hasTrackerRef={hasTrackerRef}
            cityRef={cityRef}
            provinceRef={vehicleProvinceRef}
            operationTypeRef={operationTypeRef}
            previousInsurerIdRef={previousInsurerIdRef}
            previousPolicyNumberRef={previousPolicyNumberRef}
            previousStartDateRef={previousStartDateRef}
            previousExpiryDateRef={previousExpiryDateRef}
            previousPremiumRef={previousPremiumRef}
            vendorRef={vendorMode === "locked" ? undefined : vendorRef}
            onRenewalFound={() => setOperationType("RENOVACION")}
          />
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="text-sm font-semibold">Vehículo</legend>

        <div className="flex flex-wrap gap-2">
          {Array.from({ length: riskCount }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setActiveTab(n)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold ${
                activeTab === n ? "bg-delta-navy text-white" : "border border-border bg-background text-muted"
              }`}
            >
              Riesgo {n}
            </button>
          ))}
          {riskCount < 4 && (
            <button
              type="button"
              onClick={() => {
                const next = riskCount + 1;
                setRiskCount(next);
                setActiveTab(next);
              }}
              className="rounded-lg border border-dashed border-border-strong px-3.5 py-1.5 text-xs font-bold text-muted hover:bg-background"
            >
              + Añadir riesgo
            </button>
          )}
          {riskCount > 1 && (
            <button
              type="button"
              onClick={() => {
                const next = riskCount - 1;
                setRiskCount(next);
                setActiveTab((t) => (t > next ? next : t));
              }}
              className="rounded-lg px-3.5 py-1.5 text-xs font-bold text-link underline"
            >
              Retirar riesgo {riskCount}
            </button>
          )}
        </div>
        <div hidden={activeTab !== 1} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-sm">
            Placa
            <input
              ref={plateRef}
              name="plate1"
              required
              defaultValue={editQuote?.risks[0]?.plate ?? ""}
              placeholder="PBX-1234"
              onBlur={(e) => {
                plateLookup.onBlur(e);
                equisuizaVehicleLookup1.onBlur(e);
              }}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            />
            <FieldError errors={errors} name="plate1" />
            {equisuizaVehicleLookup1.message && (
              <p className={`text-xs ${equisuizaVehicleLookup1.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
                {equisuizaVehicleLookup1.message.text}
              </p>
            )}
            {plateLookup.pending && <p className="text-xs text-muted">Buscando…</p>}
            {plateLookup.message && (
              <p className={`text-xs ${plateLookup.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
                {plateLookup.message.text}
              </p>
            )}
            {plateLookup.pendingResult && (
              <button type="button" onClick={plateLookup.applyPending} className="self-start text-xs text-link underline">
                Usar {plateLookup.pendingResult.brand} {plateLookup.pendingResult.model} de la placa
              </button>
            )}
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Marca
            <input
              ref={brandRef}
              name="brand1"
              list="brand-suggestions-1"
              required
              readOnly={vehicle1Locked}
              defaultValue={editQuote?.risks[0]?.brand ?? ""}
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
              onBlur={aigVehicleLookup1.onBlur}
              className={`rounded-lg border border-border px-3 py-2 ${vehicle1Locked ? "bg-background text-muted" : "bg-surface"}`}
            />
            <datalist id="brand-suggestions-1">
              {brands.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Modelo
            <input
              ref={modelRef}
              name="model1"
              list="model-suggestions-1"
              required
              readOnly={vehicle1Locked}
              defaultValue={editQuote?.risks[0]?.model ?? ""}
              placeholder="Escribe o elige de la lista al seleccionar marca"
              onBlur={aigVehicleLookup1.onBlur}
              className={`rounded-lg border border-border px-3 py-2 ${vehicle1Locked ? "bg-background text-muted" : "bg-surface"}`}
            />
            <datalist ref={modelDatalistRef} id="model-suggestions-1" />
            {vehicle1Locked && (
              <button type="button" onClick={correctVehicle1} className="self-start text-xs text-link underline">
                Marca/Modelo confirmados — Clic para modificar
              </button>
            )}
            {equisuizaVehicleLookup1.pending && (
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                Validando con Equisuiza…
              </p>
            )}
            {!equisuizaVehicleLookup1.pending && equisuizaVehicleLookup1.confirmed && (
              <p className="flex items-center gap-1 text-xs font-semibold text-good">
                <span aria-hidden className="animate-[pop_0.3s_ease-out]">
                  ✓
                </span>
                Válido para Equisuiza
              </p>
            )}
            {aigVehicleLookup1.message && (
              <p className={`text-xs ${aigVehicleLookup1.message.kind === "ok" ? "text-green-700" : "text-amber-700"}`}>
                {aigVehicleLookup1.message.text}
              </p>
            )}
            {aigVehicleLookup1.candidates?.map((candidate) => (
              <button
                key={candidate.label}
                type="button"
                onClick={() => aigVehicleLookup1.choose(candidate)}
                className="self-start text-xs text-link underline"
              >
                Usar {candidate.label}
              </button>
            ))}
            <input type="hidden" name="equisuizaCodMarca1" value={equisuizaCodMarca} readOnly />
            <input type="hidden" name="equisuizaCodModeloBase1" value={equisuizaCodModeloBase} readOnly />
            <input type="hidden" name="equisuizaCodTipo1" value={equisuizaCodTipo} readOnly />
            <input type="hidden" name="equisuizaPrecioPromedioCents1" value={equisuizaPrecioPromedioCents} readOnly />
            <input type="hidden" name="aigMarCodigoCore1" value={aigMarCodigoCore} readOnly />
            <input type="hidden" name="aigModCodigoCore1" value={aigModCodigoCore} readOnly />
            <input type="hidden" name="aigCodTipoVehiculo1" value={aigCodTipoVehiculo} readOnly />
            <input type="hidden" name="aigClase1" value={aigClase} readOnly />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Año
            <input
              ref={yearRef}
              name="year1"
              type="number"
              required
              readOnly={vehicle1Locked}
              defaultValue={editQuote?.risks[0]?.year ?? new Date().getFullYear()}
              className={`rounded-lg border border-border px-3 py-2 ${vehicle1Locked ? "bg-background text-muted" : "bg-surface"}`}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Tipo
            <select
              ref={bodyTypeRef}
              name="vehicleType1"
              defaultValue={editQuote?.risks[0]?.vehicleType ?? "SEDAN"}
              className="rounded-lg border border-border bg-surface px-3 py-2"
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
                name="fuelType1"
                defaultValue={editQuote?.risks[0]?.fuelType ?? "GASOLINA"}
                className="rounded-lg border border-border bg-surface px-3 py-2"
              >
                {FUEL_TYPE_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <VehicleColorPicker name="color1" initialValue={editQuote?.risks[0]?.color} colorRef={colorRef} disabled={vehicle1Locked} />

          <label className="flex flex-col gap-1 text-sm">
            Valor comercial (USD)
            <input
              ref={commercialValueRef}
              name="commercialValueDollars1"
              type="number"
              step="0.01"
              required
              defaultValue={editQuote?.risks[0]?.commercialValueDollars ?? undefined}
              onChange={(e) => checkCommercialValueTolerance(e.target.value, equisuizaPrecioPromedioCents)}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            />
            <FieldError errors={errors} name="commercialValueDollars1" />
            {commercialValueWarning && <p className="text-xs text-amber-700">{commercialValueWarning}</p>}
          </label>

          <div className="flex items-end">
            <PatioTuercaReferenceLink brandRef={brandRef} modelRef={modelRef} yearRef={yearRef} modelsByBrand={modelsByBrand} />
          </div>

          <label className="flex flex-col gap-1 text-sm">
            Extras (USD)
            <input
              ref={extrasValueRef}
              name="extrasValueDollars1"
              type="number"
              step="0.01"
              defaultValue={editQuote?.risks[0]?.extrasValueDollars ?? 0}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            Provincia
            <select
              ref={vehicleProvinceRef}
              name="province1"
              defaultValue={editQuote?.risks[0]?.province ?? ""}
              className="rounded-lg border border-border bg-surface px-3 py-2"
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
              ref={cityRef}
              name="city1"
              defaultValue={editQuote?.risks[0]?.city ?? ""}
              className="rounded-lg border border-border bg-surface px-3 py-2"
            />
          </label>

          <label className="col-span-full flex items-center gap-2 text-sm">
            <input
              ref={hasTrackerRef}
              name="hasTracker1"
              type="checkbox"
              value="true"
              defaultChecked={editQuote?.risks[0]?.hasTracker ?? false}
            />
            Tiene dispositivo de rastreo
          </label>
        </div>

        {[2, 3, 4].map(
          (n) =>
            riskCount >= n && (
              <div key={n} hidden={activeTab !== n}>
                <VehicleRiskFields
                  suffix={String(n)}
                  brands={brands}
                  modelsByBrand={modelsByBrand}
                  initialValue={editQuote?.risks[n - 1]}
                  showFuelType={showFuelType}
                  showEquisuizaLookup={showClientLocationFields}
                  showAigLookup={showFuelType}
                />
              </div>
            ),
        )}
      </fieldset>

      {formError && <p className="text-sm text-red-600">{formError}</p>}
      {state?.ok === false && "form" in state.errors && (
        <p className="text-sm text-red-600">{state.errors.form[0]}</p>
      )}

      <div className="flex gap-3">
        {!isEditing && (
          <button
            type="submit"
            formAction={draftAction}
            disabled={draftPending || pending}
            className="self-start rounded-lg border border-border-strong px-5 py-2.5 text-sm font-semibold text-foreground disabled:opacity-60"
          >
            {draftPending ? "Guardando…" : "Guardar borrador"}
          </button>
        )}
        <button
          type="submit"
          disabled={pending || draftPending}
          className="self-start rounded-lg bg-delta-navy px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
        >
          {pending ? "Guardando…" : isEditing ? "Guardar cambios" : "Generar comparativa →"}
        </button>
      </div>
      </div>
    </form>
  );
}
