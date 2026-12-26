# Postmortem — reclamo real de cliente (Stepway Intens Fase II) y endurecimiento de AIG/Equisuiza

**Fecha:** 2026-12-23 a 2026-12-26
**Disparador:** reclamo real de soporte (cédula 1709540924, "LOOR SANTANDER MARIA ESPERANZA", Renault Stepway Intens Fase II, valor asegurado $15.200) reenviado por el equipo (Diego) mostrando: AIG fallando el match de catálogo, Equisuiza funcionando bien, y Generali calculando una prima que no coincidía con su propia plataforma real.

## Resumen para quien no leyó el detalle

- El bug de sobre-escritura de Marca/Modelo (Ecuador/ANT pisando lo que el agente ya había escrito a mano) **está arreglado y desplegado en staging**.
- El catálogo de AIG **ya no falla en seco** cuando hay ambigüedad real (TM/TA del mismo trim) — ahora le ofrece al agente las opciones para confirmar con un clic.
- El plan grande de "endurecer Equisuiza" (rate limit diario, bloqueo de pesados/motos, tolerancia ±15%, flujo visual de validación, ocultar columna) **ya estaba completo desde antes de esta investigación** — se verificó contra el código real, no hizo falta tocar nada.
- Generali devuelve HTTP 404 real en `/api/v1/tarificador` en staging — David lo escala directamente con Generali, no requiere cambio de código todavía.
- La ambigüedad fina de AIG para el caso puntual de la Stepway (si el vehículo real es manual o automático) sigue sin poder confirmarse sin que el agente lo diga — eso ya no es un bug, es información que solo el agente/cliente tiene.

## Investigación

Se reprodujo el caso en vivo contra staging real (no en local — `.env.local` no tiene credenciales de AIG/Generali configuradas), usando una sesión de administrador autenticada vía Claude in Chrome.

1. **AIG**: el catálogo real de AIG (`marcas/listar-marcas-aig` + `modelos/listar-modelos-descripcion-alta-gama`) no traía ninguna entrada que calzara con el texto "STEPWAY INTENS FASE II AC 1.6 5P 4X2 TM" ni "...TA" de forma exacta. Investigación previa (sesión anterior, commit `32ea612`) ya había resuelto un caso similar (tolerar diferencia de transmisión cuando solo hay una variante), pero el catálogo real de AIG resultó tener **ambas** variantes (TM y TA) para ese trim — la lógica existente se rehusaba a adivinar entre 2 candidatos y fallaba con "AIG no reconoce...".
2. **Generali**: se intentó cotizar directo contra Generali (no se tienen credenciales crudas del broker, así que se probó contra el flujo real de staging). El endpoint `/auth` respondía token OK, pero `/api/v1/tarificador` devolvía HTTP 404 en vivo.
3. **Equisuiza**: funcionando correctamente — se usó como referencia para confirmar que el resto de la plataforma sí procesa bien este tipo de caso.
4. Durante la reproducción en vivo se encontró, por separado, el bug real de sobre-escritura: al tipear Marca/Modelo a mano y luego la Placa, Ecuador/ANT pisaba esos datos sin aviso.

## Cambios implementados

### 1. Ecuador/ANT ya no pisa datos escritos a mano (commit `d33f40e`, desplegado)

- `src/components/shared/usePlateLookup.ts`: ahora rastrea (`lastWritten`) qué fue lo último que el propio hook escribió en Marca/Modelo. Solo autocompleta si el campo está vacío o tiene exactamente ese valor previo; si el agente ya escribió otro dato, no lo pisa — muestra "Encontrado para esta placa: X — no se aplicó porque ya hay otros datos escritos" + botón "Usar X de la placa".
- `NuevaCotizacionForm.tsx` / `VehicleRiskFields.tsx`: botón nuevo para aplicar la sugerencia a mano.
- Equisuiza sigue ganando siempre sin preguntar (sin cambios — su dato es la fuente oficial).
- **Verificado en vivo contra staging real** tras el despliegue: se reprodujo el flujo completo (Marca/Modelo manual → placa real `PFI3064`) y se confirmó el comportamiento esperado.

### 2. "Plan B" de ambigüedad en el catálogo de AIG (sin desplegar aún al cierre de este documento)

- `aig.types.ts`: nuevo tipo `AigVehicleCatalogResolution` con 3 estados (`MATCHED` / `AMBIGUOUS` / `NOT_FOUND`) en vez de `match | null`.
- `aig-catalog-client.ts` (`resolveAigVehicleCatalog`): cuando ignorar el token de transmisión deja 2+ candidatos (antes: se rendía igual que "no existe"), ahora devuelve esos candidatos con su nombre real de AIG (`AMBIGUOUS`).
- `aig-quote.adapter.ts`: si no hay match cacheado y la resolución es ambigua, el mensaje de error lista los candidatos en vez del genérico "no reconoce".
- `lookup.actions.ts` (`lookupAigVehicleCatalog`) y `useAigVehicleLookup.ts`: propagan el estado `AMBIGUOUS` hasta la UI.
- `NuevaCotizacionForm.tsx` / `VehicleRiskFields.tsx`: botones "Usar `<candidato>`" (mismo patrón que el fix de Ecuador/ANT) para que el agente confirme con un clic cuál de las variantes aplica — nunca se autoelige.
- Tests nuevos/actualizados en `aig-catalog-client.test.ts` y `aig-quote.adapter.test.ts` cubriendo el caso ambiguo (Sandero TM/TA).
- `npm run typecheck && npm run lint && npm run test` → limpio, 241/241 tests.

### 3. Confirmado: el plan grande de "endurecer Equisuiza" ya estaba completo

Se encontró un archivo de plan guardado (de una sesión de planificación anterior) describiendo 5 mejoras a Equisuiza. Al verificar contra el código real, las 5 ya estaban implementadas desde el commit `73266b8` (antes de esta investigación):

- Rate limit diario (`equisuiza-daily`, 150/24h) además del límite por minuto.
- Bloqueo por `cod_tipo` no permitido (pesados/motos) vía `ALLOWED_EQUISUIZA_COD_TIPO`.
- Tolerancia ±15% corregida a `preciopromedio` (no `precioventa`) — confirmado en vivo contra staging ($51.100 sugerido).
- Flujo visual "Validando con Equisuiza…" → "✓ Válido para Equisuiza" — confirmado en vivo.
- `apiBlocked`/`apiBlockReason` + toast autocerrable en vez de columna de error permanente.

No se tocó nada de esto — el archivo de plan guardado quedó desactualizado y debería descartarse.

## Trabajo operativo (no código)

- Se creó la cuenta `aig@test.com` en staging real (rol Freelance, ramo Autos) para que el equipo de AIG pruebe staging, con link de clave de un solo uso.
- Se corrieron las migraciones pendientes de la base de datos (solicitado al inicio de la sesión, previo a esta investigación).
- Se eliminó la cotización de prueba `COT-2026-00108` (creada durante la investigación) de staging real.

## Pendiente / fuera de alcance de esta sesión

- **Generali HTTP 404 en `/api/v1/tarificador`**: David lo maneja directamente con el contacto técnico de Generali — no requiere cambio de código de nuestro lado todavía (podría ser el ambiente sandbox, no necesariamente un bug nuestro).
- El "plan B" de AIG resuelve la ambigüedad **con confirmación del agente**, pero no puede adivinar con certeza la transmisión real del vehículo cuando ninguna fuente (Equisuiza, ANT) la trae — esto requiere que el agente la confirme a mano, no es resoluble solo con más heurísticas de texto.
