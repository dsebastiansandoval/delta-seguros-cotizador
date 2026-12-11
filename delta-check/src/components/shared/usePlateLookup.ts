"use client";

import { useRef, useState, useTransition, type FocusEvent, type RefObject } from "react";
import { lookupVehicleByPlate } from "@/actions/lookup.actions";
import { provinceFromPlate } from "@/domains/lookup/plate-province";

const PLATE_FORMAT = /^[A-Za-z]{2,3}[\s-]?\d{3,4}$/;

/**
 * Autocompletado automático de Marca/Modelo/Año/Color/Tipo al salir del
 * campo "Placa" (EcuadorAPI). Dispara solo si el valor tiene pinta de placa
 * ecuatoriana — nunca en cada tecla.
 *
 * La provincia (dónde se matriculó el vehículo) se calcula local e
 * instantáneamente desde la primera letra de la placa
 * (`provinceFromPlate`) — no espera la respuesta de EcuadorAPI, igual
 * criterio que la provincia por cédula (`useDocumentLookup.ts`).
 */
export function usePlateLookup({
  brandRef,
  modelRef,
  yearRef,
  colorRef,
  bodyTypeRef,
  provinceRef,
  skipVehicleFields,
  onFound,
}: {
  brandRef: RefObject<HTMLInputElement | null>;
  modelRef: RefObject<HTMLInputElement | null>;
  yearRef: RefObject<HTMLInputElement | null>;
  colorRef?: RefObject<HTMLInputElement | null>;
  bodyTypeRef?: RefObject<HTMLSelectElement | null>;
  provinceRef?: RefObject<HTMLSelectElement | null>;
  /**
   * Se consulta recién cuando la respuesta de Ecuador/ANT llega (no al
   * dispararla) — si da `true`, Equisuiza ya validó y bloqueó Marca/Modelo/
   * Año/Color para esta placa (ver useEquisuizaVehicleLookup.ts) y Ecuador
   * NO debe sobrescribirlos (Provincia/Tipo de carrocería, que son campos
   * propios nuestros y no vienen de Equisuiza, se completan igual). Equisuiza
   * siempre manda sin importar el orden de respuesta de las dos llamadas.
   */
  skipVehicleFields?: () => boolean;
  /**
   * Se completa Marca/Modelo escribiendo el `.value` del ref directo, sin
   * pasar por un `<input>` real — el navegador nunca dispara su propio
   * evento `blur`, así que un lookup que dependa de ese blur (ej. la
   * homologación de catálogo de AIG, ver useAigVehicleLookup.ts) nunca se
   * entera solo. Este callback es el gancho para dispararlo a mano.
   */
  onFound?: () => void;
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const lastLookedUp = useRef<string | null>(null);

  function onBlur(event: FocusEvent<HTMLInputElement>) {
    const value = event.target.value.trim();
    setMessage(null);
    if (!value || !PLATE_FORMAT.test(value)) return;
    if (value === lastLookedUp.current) return;

    if (provinceRef?.current) {
      const province = provinceFromPlate(value);
      if (province) provinceRef.current.value = province;
    }

    startTransition(async () => {
      try {
        const result = await lookupVehicleByPlate(value);
        lastLookedUp.current = value;

        if (result.status === "FOUND") {
          // Caso borde: Equisuiza respondió ANTES que Ecuador y ya validó/
          // bloqueó estos campos — Equisuiza siempre manda, Ecuador no
          // sobrescribe (ver nota de skipVehicleFields arriba).
          if (!skipVehicleFields?.()) {
            if (brandRef.current) brandRef.current.value = result.brand;
            if (modelRef.current) modelRef.current.value = result.model;
            if (yearRef.current) yearRef.current.value = String(result.year);
            if (colorRef?.current && result.color) {
              colorRef.current.value = result.color;
              colorRef.current.dispatchEvent(new Event("input", { bubbles: true }));
            }
          }
          // EcuadorAPI solo distingue LIVIANO/PICKUP (ver inferBodyType en el
          // adaptador) — no alcanza para saber cuál de los 5 subtipos LIVIANO
          // (Hatchback/Sedán/Coupé/Station Wagon/Jeep) es. Solo se autocompleta
          // cuando sí está seguro de que es Pickup; el resto lo elige el agente.
          // Provincia/Tipo de carrocería son campos propios nuestros (no de
          // Equisuiza), se completan sin importar el bloqueo de arriba.
          if (bodyTypeRef?.current && result.bodyType === "PICKUP") bodyTypeRef.current.value = "PICKUP";
          setMessage({ kind: "ok", text: `Encontrado: ${result.brand} ${result.model} ${result.year}` });
          onFound?.();
        } else if (result.status === "NOT_FOUND") {
          setMessage({ kind: "error", text: "No se encontró esa placa — completa los datos a mano" });
        } else {
          setMessage({ kind: "error", text: result.message });
        }
      } catch {
        setMessage({ kind: "error", text: "No se pudo consultar la placa — completa los datos a mano" });
      }
    });
  }

  return { onBlur, message, pending };
}
