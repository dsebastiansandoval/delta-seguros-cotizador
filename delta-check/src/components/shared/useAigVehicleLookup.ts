"use client";

import { useRef, useState, useTransition, type RefObject } from "react";
import { lookupAigVehicleCatalog } from "@/actions/lookup.actions";
import type { AigVehicleCatalogCandidate, AigVehicleCatalogMatch } from "@/domains/quoting/gateways/aig/aig.types";

/**
 * Homologación marca+modelo contra el catálogo real de AIG al perder foco
 * Marca o Modelo (el que se complete último) — solo cuando AIG participa
 * (`enabled`). Necesita ambos campos con valor, a diferencia de la placa
 * (useEquisuizaVehicleLookup.ts), porque el match es contra el texto que
 * ya se escribió, no contra un registro propio por placa.
 *
 * El catálogo resuelto va a `onResolved` como estado de React, no se
 * escribe por ref — ver la nota en useEquisuizaVehicleLookup.ts sobre por
 * qué un `<input type="hidden">` no controlado pierde el valor.
 */
export function useAigVehicleLookup({
  enabled,
  brandRef,
  modelRef,
  onResolved,
}: {
  enabled: boolean;
  brandRef: RefObject<HTMLInputElement | null>;
  modelRef: RefObject<HTMLInputElement | null>;
  onResolved: (match: AigVehicleCatalogMatch) => void;
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [candidates, setCandidates] = useState<AigVehicleCatalogCandidate[] | null>(null);
  const [pending, startTransition] = useTransition();
  const lastLookedUp = useRef<string | null>(null);

  function onBlur() {
    if (!enabled) return;
    const brand = brandRef.current?.value.trim();
    const model = modelRef.current?.value.trim();
    setMessage(null);
    setCandidates(null);
    if (!brand || !model) return;
    const key = `${brand}|${model}`;
    if (key === lastLookedUp.current) return;

    startTransition(async () => {
      try {
        const result = await lookupAigVehicleCatalog(brand, model);
        lastLookedUp.current = key;

        if (result.status === "FOUND") {
          setMessage({ kind: "ok", text: "AIG reconoce esta marca/modelo" });
          onResolved({
            marCodigoCore: result.marCodigoCore,
            modCodigoCore: result.modCodigoCore,
            modCodTipoVehiculo: result.modCodTipoVehiculo,
            clase: result.clase,
          });
        } else if (result.status === "AMBIGUOUS") {
          // Plan B: no se autoelige entre candidatos (ej. TM/TA del mismo
          // trim) — se ofrecen para que el agente confirme cuál es, en vez
          // de fallar directo como un "no reconoce" genuino.
          setCandidates(result.candidates);
          setMessage({ kind: "error", text: `AIG tiene ${result.candidates.length} coincidencias posibles — confirma cuál aplica` });
        } else if (result.status === "NOT_FOUND") {
          setMessage({ kind: "error", text: `AIG no reconoce "${brand} ${model}" en su catálogo` });
        } else if (result.status === "ERROR") {
          setMessage({ kind: "error", text: result.message });
        }
      } catch {
        setMessage({ kind: "error", text: "No se pudo consultar el catálogo de AIG" });
      }
    });
  }

  /** El agente elige a mano entre los candidatos ambiguos (ver `candidates`). */
  function choose(candidate: AigVehicleCatalogCandidate) {
    setCandidates(null);
    setMessage({ kind: "ok", text: `AIG reconoce: ${candidate.label}` });
    onResolved(candidate.match);
  }

  function reset() {
    lastLookedUp.current = null;
    setMessage(null);
    setCandidates(null);
  }

  return { onBlur, message, pending, reset, candidates, choose };
}
