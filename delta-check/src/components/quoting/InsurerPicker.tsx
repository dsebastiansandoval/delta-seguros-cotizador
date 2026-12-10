"use client";

/**
 * Selector de aseguradoras al empezar la cotización (Autos) — pedido de
 * David, nov-2026: antes, las 13 arrancaban ocultas en "Configurar oferta"
 * hasta que el agente las "cotizaba" una por una; ahora elige quién
 * participa de entrada, con tarjetas con el logo de cada una. Se puede
 * desmarcar después, o agregar una que no se eligió acá, desde "Configurar
 * oferta" — este selector solo decide el estado inicial (ver
 * offerService.applyInsurerSelection).
 *
 * Checkboxes planos con el mismo `name` (no un <select multiple>, más
 * incómodo de usar) — el navegador los junta todos bajo `insurerIds` y el
 * servidor los lee con `formData.getAll("insurerIds")`. Todas arrancan
 * desmarcadas (pedido explícito de David): el agente marca con cuáles
 * quiere cotizar, no al revés.
 *
 * `onSelectionChange` (opcional) avisa al padre qué ids quedan marcados en
 * cada cambio — por delegación de eventos sobre el fieldset, sin volver
 * controlados los checkboxes — para que NuevaCotizacionForm pueda mostrar
 * campos que solo aplican si cierta aseguradora participa (ej: Combustible,
 * que AIG exige para cotizar por API).
 */
export function InsurerPicker({
  insurers,
  onSelectionChange,
}: {
  insurers: Array<{ id: string; code: string; name: string }>;
  onSelectionChange?: (selectedIds: string[]) => void;
}) {
  return (
    <fieldset
      className="flex flex-col gap-2"
      onChange={(e) => {
        if (!onSelectionChange) return;
        const checked = Array.from(
          e.currentTarget.querySelectorAll<HTMLInputElement>('input[name="insurerIds"]:checked'),
        ).map((el) => el.value);
        onSelectionChange(checked);
      }}
    >
      <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Aseguradoras a cotizar</legend>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
        {insurers.map((insurer) => (
          <label
            key={insurer.id}
            className="relative flex flex-col items-center gap-2 rounded-xl border-2 border-border bg-surface p-3 text-center cursor-pointer transition-colors has-[:checked]:border-delta-blue has-[:checked]:bg-accent-100"
          >
            {/* Sin casilla visible (pedido de David) — toda la tarjeta es el control; `sr-only` la saca de la vista sin desactivarla (el click en cualquier parte del <label> la sigue marcando). El resaltado de "seleccionado" es el borde/fondo de abajo (has-[:checked]:...). */}
            <input type="checkbox" name="insurerIds" value={insurer.id} className="sr-only" />
            {/* Chip blanco fijo (no sigue el tema): los logos vienen con fondo blanco/claro
                de la aseguradora — sobre la tarjeta oscura se ve como un recorte feo. */}
            <div className="flex h-10 w-full items-center justify-center rounded-md bg-white p-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element -- logo chico y fijo, no vale la pena next/image acá (mismo criterio que delta-logo.png) */}
              <img src={`/insurer-logos/${insurer.code}.png`} alt={insurer.name} className="h-full w-full object-contain" />
            </div>
            <span className="text-xs leading-tight">{insurer.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
