"use client";

import { useRef, useState, useTransition, type FocusEvent, type RefObject } from "react";
import { lookupEquisuizaVehicleByPlate } from "@/actions/lookup.actions";

const PLATE_FORMAT = /^[A-Za-z]{2,3}[\s-]?\d{3,4}$/;

/**
 * Prellenado del catálogo marca/modelo de Equisuiza (datosVehiculo) al
 * perder foco "Placa" — solo cuando Equisuiza participa en la cotización
 * (`enabled`). Mismo patrón que usePlateLookup.ts (debounce por blur,
 * nunca por tecla, `lastLookedUp` para no repetir). Si hay match, llena
 * Marca/Modelo (mismos refs que ya usa EcuadorAPI) y pide guardar el
 * catálogo cacheado vía `onResolved` (estado de React, no refs — ver nota
 * abajo) — `reset()` lo deshace para un botón "Corregir".
 *
 * IMPORTANTE: los campos ocultos de catálogo NO se escriben por ref/DOM
 * directo (`inputRef.current.value = ...`) como sí hacen Marca/Modelo —
 * React restaura el valor de un `<input type="hidden">` no controlado en
 * cada re-render posterior (encontrado probando en vivo, no documentado a
 * simple vista), así que esos campos van como estado de React controlado
 * (`value`, no `defaultValue`) en el componente que usa este hook.
 */
export function useEquisuizaVehicleLookup({
  enabled,
  brandRef,
  modelRef,
  onResolved,
}: {
  enabled: boolean;
  brandRef: RefObject<HTMLInputElement | null>;
  modelRef: RefObject<HTMLInputElement | null>;
  /** Marca/modelo resueltos van como estado controlado — ver nota arriba. */
  onResolved: (codes: { codMarca: string; codModeloBase: string }) => void;
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const lastLookedUp = useRef<string | null>(null);

  function onBlur(event: FocusEvent<HTMLInputElement>) {
    if (!enabled) return;
    const value = event.target.value.trim();
    setMessage(null);
    if (!value || !PLATE_FORMAT.test(value)) return;
    if (value === lastLookedUp.current) return;

    startTransition(async () => {
      try {
        const result = await lookupEquisuizaVehicleByPlate(value);
        lastLookedUp.current = value;

        if (result.status === "FOUND") {
          if (brandRef.current) brandRef.current.value = result.marca;
          if (modelRef.current) modelRef.current.value = result.modelo;
          setMessage({ kind: "ok", text: `Equisuiza reconoce: ${result.marca} ${result.modelo}` });
          onResolved({ codMarca: result.codMarca, codModeloBase: result.codModeloBase });
        } else if (result.status === "NOT_FOUND") {
          setMessage({ kind: "error", text: "Equisuiza no tiene catálogo para esta placa — completa los datos a mano" });
        } else if (result.status === "ERROR") {
          setMessage({ kind: "error", text: result.message });
        }
        // NOT_CONFIGURED: en silencio, no es un problema de este riesgo puntual.
      } catch {
        setMessage({ kind: "error", text: "No se pudo consultar el catálogo de Equisuiza" });
      }
    });
  }

  /** Para el botón "Corregir" — permite que un próximo blur vuelva a disparar. */
  function reset() {
    lastLookedUp.current = null;
    setMessage(null);
  }

  return { onBlur, message, pending, reset };
}
