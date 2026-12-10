"use client";

import { useRef, useTransition, type FocusEvent, type RefObject } from "react";
import { lookupEquisuizaClientByDocument } from "@/actions/lookup.actions";
import { isValidCedula, isValidRuc } from "@/domains/lookup/cedula.validator";

/**
 * Prellenado silencioso de `cli_cod_est_civil` de Equisuiza al perder foco
 * "Documento" — solo cuando Equisuiza participa (`enabled`). A propósito
 * sin mensaje visible ni autocompletado del <select> "Estado civil": ese
 * código solo alimenta CodEstadoCivil del paso f) de Equisuiza (ver
 * equisuiza-quote.adapter.ts) y puede venir desactualizado del lado de
 * ellos — mezclarlo con nuestro propio campo de estado civil (que también
 * usan AIG/Latina/Cóndor) sería un riesgo de dato cruzado sin beneficio.
 *
 * El código va a `onFound` como estado de React — ver la nota en
 * useEquisuizaVehicleLookup.ts sobre por qué un `<input type="hidden">`
 * no controlado (ref + .value =) pierde el valor en el siguiente render.
 */
export function useEquisuizaClientLookup({
  enabled,
  documentTypeRef,
  onFound,
}: {
  enabled: boolean;
  documentTypeRef: RefObject<HTMLSelectElement | null>;
  onFound: (codEstadoCivil: number) => void;
}) {
  const [pending, startTransition] = useTransition();
  const lastLookedUp = useRef<string | null>(null);

  function onBlur(event: FocusEvent<HTMLInputElement>) {
    if (!enabled) return;
    const value = event.target.value.trim();
    const documentType = documentTypeRef.current?.value;
    if (!value || (documentType !== "CEDULA" && documentType !== "RUC")) return;
    if (documentType === "CEDULA" && !isValidCedula(value)) return;
    if (documentType === "RUC" && !isValidRuc(value)) return;
    if (value === lastLookedUp.current) return;

    startTransition(async () => {
      try {
        const result = await lookupEquisuizaClientByDocument(value);
        lastLookedUp.current = value;
        if (result.status === "FOUND") onFound(result.codEstadoCivil);
      } catch {
        // Silencioso — no bloquea el flujo; si esto falla, "Obtener planes
        // Equisuiza" lo resuelve solo más tarde (mismo criterio que si
        // nunca se pasó por acá).
      }
    });
  }

  return { onBlur, pending };
}
