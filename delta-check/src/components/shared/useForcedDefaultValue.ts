"use client";

import { useState } from "react";

/**
 * Para campos no controlados (`defaultValue`/`ref.current.value =`) que se
 * prellenan por API (ver useEquisuizaClientLookup.ts) y necesitan
 * sobrevivir un re-render del padre que llegue DESPUÉS de asignarlos —
 * encontrado probando en vivo: un re-render tardío (ej. el lookup pago de
 * fecha de nacimiento de EcuadorAPI, que puede tardar bastante más que el
 * resto) puede hacer que React reaplique el `defaultValue` original de un
 * `<select>` (y, antes, de un `<input type="hidden">`) y borre el valor ya
 * asignado — un `<input type="text">` no sufre esto, pero no vale la pena
 * confiar en esa diferencia campo por campo.
 *
 * La solución es forzar un remount real del elemento (`key` distinta) con
 * el `defaultValue` correcto ya puesto desde su creación — así no hay
 * "valor viejo" que un re-render posterior pueda restaurar, porque ese
 * nodo viejo ya no existe.
 */
export function useForcedDefaultValue(initial: string) {
  const [state, setState] = useState({ key: 0, value: initial });

  function setValue(value: string) {
    setState((s) => ({ key: s.key + 1, value }));
  }

  return { key: state.key, defaultValue: state.value, setValue };
}
