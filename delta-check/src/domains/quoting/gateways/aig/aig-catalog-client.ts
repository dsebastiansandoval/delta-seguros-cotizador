import { callAig } from "./aig-http";
import { env } from "@/lib/env";
import type { AigMarca, AigModelo, AigVehicleCatalogResolution } from "./aig.types";

/**
 * Homologación de marca/modelo contra el catálogo real de AIG — a
 * diferencia de Equisuiza (que no expone un catálogo consultable y quedó
 * como stub pendiente de Danilo), AIG sí tiene `marcas/listar-marcas-aig` y
 * `modelos/listar-modelos-descripcion-alta-gama` como GET públicos, así que
 * esto se resuelve en vivo en cada cotización, por nombre normalizado
 * (mayúsculas, sin tildes, espacios colapsados) — nuestro catálogo interno
 * (`vehicle_brands`/`vehicle_models`) no tiene el `marCodigoCore`/
 * `modCodigoCore` de AIG, y no hay garantía de que los nombres coincidan
 * carácter a carácter. Un caso puntual ya detectado: nuestro catálogo
 * escribe el cilindraje con punto decimal ("1.5", "1.6", "2.0") y el de AIG
 * lo escribe sin punto ("15", "16", "20") — p.ej. nuestro "GROOVE LTZ AC 1.5
 * 5P 4X2 TM" vs su "GROOVE LTZ AC 15 5P 4X2 TM" — por eso también se quita
 * el punto antes de comparar.
 */
function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\./g, "");
}

/**
 * Segundo caso puntual detectado (2026-12-11, cliente real): nuestro texto
 * (sacado de Equisuiza/ANT) trae "EQA 350 I AC 5P 4X4 TA EV" y el cat\u00e1logo
 * real de AIG tiene "EQA 350 AC 5P 4X4 TA EV" \u2014 la "I" de m\u00e1s no calza con
 * nada. Se quitan los tokens de UNA sola letra (separados por espacio) como
 * segundo intento, nunca como primero: un trim real (ej. "CROSS", "SPORT")
 * nunca mide 1 car\u00e1cter, as\u00ed que esto no se confunde con un modelo distinto.
 */
function stripSingleLetterTokens(value: string): string {
  return value
    .split(" ")
    .filter((token) => token.length !== 1)
    .join(" ");
}

/**
 * Tercer caso puntual detectado (2026-12-16, cliente real): nuestro texto
 * trae "RENAULT STEPWAY INTENS FASE II AC 1.6 5P 4X2 TM" pero el catálogo
 * real de AIG para ese trim solo tiene la versión automática ("STEPWAY
 * INTENS FASE II AC 16 5P 4X2 TA") — confirmado en vivo contra
 * marcas/modelos reales de AIG, no existe entrada manual para ese modelo.
 * La propia plataforma de AIG lo cotizó igual: el agente elige a mano el
 * código más cercano, porque para la tarifa (modCodTipoVehiculo/clase) la
 * transmisión no distingue. Se imita ese criterio, pero SOLO cuando, al
 * ignorar el token de transmisión, queda una única coincidencia — si el
 * catálogo tiene ambas variantes por separado (p.ej. "SANDERO DYNAMIQUE AC
 * 16 4P 4X2" sí trae TM y TA como modelos distintos), la ambigüedad hace
 * que esto no aplique y se siga reportando "no reconoce".
 */
const TRANSMISSION_TOKENS = new Set(["TM", "TA", "MT", "AT", "CVT"]);

function ignoreTransmissionToken(value: string): string {
  return value
    .split(" ")
    .filter((token) => !TRANSMISSION_TOKENS.has(token))
    .join(" ");
}

async function fetchMarcas(token: string): Promise<AigMarca[] | null> {
  const result = await callAig("marcas/listar-marcas-aig", {
    method: "GET",
    query: { empresa: env.AIG_EMPRESA, plataforma: "web" },
    token,
  });
  if (!result.ok) return null;
  const data = result.data as { marcas?: AigMarca[] } | null;
  return Array.isArray(data?.marcas) ? data.marcas : null;
}

async function fetchModelos(token: string, marCodigoCore: number): Promise<AigModelo[] | null> {
  const result = await callAig("modelos/listar-modelos-descripcion-alta-gama", {
    method: "GET",
    query: { empresa: env.AIG_EMPRESA, marca: String(marCodigoCore) },
    token,
  });
  if (!result.ok) return null;
  const data = result.data as { modelos?: AigModelo[] } | null;
  return Array.isArray(data?.modelos) ? data.modelos : null;
}

/**
 * "NOT_FOUND" cuando la marca no existe, el catálogo no responde, o el
 * modelo no tiene ninguna coincidencia ni ambigua. "AMBIGUOUS" es el "plan
 * B" (2026-12-26, pedido de David tras el caso Stepway Intens Fase II que
 * seguía fallando en vivo): cuando ignorar el token de transmisión deja 2+
 * candidatos (p.ej. el catálogo real de AIG trae TM y TA por separado para
 * el mismo trim), en vez de rendirse igual que un "no existe" genuino, se
 * devuelven los candidatos para que la UI deje al agente elegir con un
 * clic (ver useAigVehicleLookup.ts) — nunca se autoelige entre ellos.
 */
export async function resolveAigVehicleCatalog(token: string, brand: string, model: string): Promise<AigVehicleCatalogResolution> {
  const marcas = await fetchMarcas(token);
  if (!marcas) return { status: "NOT_FOUND" };

  const brandMatch = marcas.find((m) => normalize(m.marNombre) === normalize(brand));
  if (!brandMatch) return { status: "NOT_FOUND" };

  const modelos = await fetchModelos(token, brandMatch.marCodigoCore);
  if (!modelos) return { status: "NOT_FOUND" };

  const toMatch = (m: AigModelo) => ({
    marCodigoCore: brandMatch.marCodigoCore,
    modCodigoCore: m.modCodigoCore,
    modCodTipoVehiculo: m.modCodTipoVehiculo,
    clase: m.clase,
  });

  const normalizedModel = normalize(model);
  const modelMatch =
    modelos.find((m) => normalize(m.modNombre) === normalizedModel) ??
    modelos.find((m) => stripSingleLetterTokens(normalize(m.modNombre)) === stripSingleLetterTokens(normalizedModel));

  if (modelMatch) return { status: "MATCHED", match: toMatch(modelMatch) };

  const target = ignoreTransmissionToken(stripSingleLetterTokens(normalizedModel));
  const candidates = modelos.filter((m) => ignoreTransmissionToken(stripSingleLetterTokens(normalize(m.modNombre))) === target);
  if (candidates.length === 1) return { status: "MATCHED", match: toMatch(candidates[0]) };
  if (candidates.length > 1) {
    return { status: "AMBIGUOUS", candidates: candidates.map((m) => ({ label: m.modNombre, match: toMatch(m) })) };
  }
  return { status: "NOT_FOUND" };
}
