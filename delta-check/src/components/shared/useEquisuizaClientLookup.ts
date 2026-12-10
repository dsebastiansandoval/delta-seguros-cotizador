"use client";

import { useRef, useTransition, type FocusEvent, type RefObject } from "react";
import { lookupEquisuizaClientByDocument } from "@/actions/lookup.actions";
import { isValidCedula, isValidRuc } from "@/domains/lookup/cedula.validator";

/**
 * Prellenado de "a) Información Cliente" de Equisuiza al perder foco
 * "Documento" — solo cuando Equisuiza participa (`enabled`). `onFound`
 * recibe todo lo que vino: `codEstadoCivil` (siempre, es la condición de
 * "FOUND") y, si vinieron, `firstName`/`lastName`/`birthDate`/`city`/
 * `address`/`maritalStatus`/`gender` — cada uno se usa distinto:
 *
 * - `codEstadoCivil` va oculto, sin tocar el <select> "Estado civil" — ese
 *   código solo alimenta CodEstadoCivil del paso f) de Equisuiza (ver
 *   equisuiza-quote.adapter.ts) y no tiene por qué coincidir con el
 *   `maritalStatus` que sí ven AIG/Latina/Cóndor.
 * - `firstName`/`lastName`/`birthDate`/`city`/`address` SÍ prellenan los
 *   campos visibles y se bloquean después (ver NuevaCotizacionForm.tsx) —
 *   Equisuiza pisa lo que haya puesto el SRI/EcuadorAPI, a propósito:
 *   cuando Equisuiza participa, su dato es el que se usa para cotizar con
 *   ellos, así que es el que manda.
 * - `maritalStatus`/`gender` (en texto) son solo una SUGERENCIA — igual
 *   que useGenderSuggestion.ts: se ofrecen, nunca pisan un valor que el
 *   agente ya haya elegido a mano.
 */
export function useEquisuizaClientLookup({
  enabled,
  documentTypeRef,
  onFound,
}: {
  enabled: boolean;
  documentTypeRef: RefObject<HTMLSelectElement | null>;
  onFound: (info: {
    codEstadoCivil: number;
    firstName: string | null;
    lastName: string | null;
    birthDate: string | null;
    city: string | null;
    address: string | null;
    maritalStatus: "CASADO" | "DIVORCIADO" | "SOLTERO" | "UNION_DE_HECHO" | "VIUDO" | null;
    gender: "MASCULINO" | "FEMENINO" | null;
  }) => void;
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
        if (result.status === "FOUND") {
          onFound({
            codEstadoCivil: result.codEstadoCivil,
            firstName: result.firstName,
            lastName: result.lastName,
            birthDate: result.birthDate,
            city: result.city,
            address: result.address,
            maritalStatus: result.maritalStatus,
            gender: result.gender,
          });
        }
      } catch {
        // Silencioso — no bloquea el flujo; si esto falla, "Obtener planes
        // Equisuiza" lo resuelve solo más tarde (mismo criterio que si
        // nunca se pasó por acá).
      }
    });
  }

  return { onBlur, pending };
}
