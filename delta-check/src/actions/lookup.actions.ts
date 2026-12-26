"use server";

import { withOrganization } from "@/db";
import { requirePermission } from "@/domains/identity/services/rbac.service";
import { SriCedulaLookupAdapter } from "@/domains/lookup/gateways/sri-cedula-lookup.adapter";
import { WebServicesEcCedulaLookupAdapter } from "@/domains/lookup/gateways/webservices-ec-cedula-lookup.adapter";
import { EcuadorApiPlateLookupAdapter } from "@/domains/lookup/gateways/ecuadorapi-plate-lookup.adapter";
import { EcuadorApiBirthDateLookupAdapter } from "@/domains/lookup/gateways/ecuadorapi-birthdate-lookup.adapter";
import type { DocumentLookupResult } from "@/domains/lookup/gateways/cedula-lookup.gateway";
import type { VehiclePlateLookupResult } from "@/domains/lookup/gateways/vehicle-plate-lookup.gateway";
import type { BirthDateLookupResult } from "@/domains/lookup/gateways/birthdate-lookup.gateway";
import {
  lookupEquisuizaClientInfo,
  lookupEquisuizaVehicleCatalog,
  type EquisuizaLookupResult,
} from "@/domains/quoting/gateways/equisuiza/equisuiza-quote.adapter";
import { generateAigToken } from "@/domains/quoting/gateways/aig/aig-http";
import { resolveAigVehicleCatalog } from "@/domains/quoting/gateways/aig/aig-catalog-client";
import type { AigVehicleCatalogCandidate, AigVehicleCatalogMatch } from "@/domains/quoting/gateways/aig/aig.types";
import { audit } from "@/domains/shared/audit";
import { rateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";

const documentGateway = new SriCedulaLookupAdapter();
const documentFallbackGateway = new WebServicesEcCedulaLookupAdapter();
const plateGateway = new EcuadorApiPlateLookupAdapter();
const birthDateGateway = new EcuadorApiBirthDateLookupAdapter();

/**
 * Autocompletar nombres/razón social desde cédula o RUC — primero el SRI
 * (gratis), y solo si NOT_FOUND se encadena WebServices.ec (pago,
 * $0.05/cédula) como respaldo. El SRI solo tiene RUC de persona natural si
 * está registrada como contribuyente — un empleado común no sale ahí, por
 * eso hace falta el respaldo (ver Workstream B del plan de la reunión
 * 6-nov). Nunca en paralelo, para no gastar la consulta paga cuando el SRI
 * ya resolvió. Dispara solo al perder foco el campo "Documento" (ver
 * `useDocumentLookup.ts`), nunca bloquea el flujo: cualquier resultado que
 * no sea FOUND deja los campos para digitación manual. Se audita porque es
 * una consulta de identidad de un tercero (ARCHITECTURE.md §9,
 * client:read_pii — mismo permiso que ver la cédula/nombre del cliente).
 */
export async function lookupPersonByDocument(
  documentNumber: string,
  documentType: "CEDULA" | "RUC",
): Promise<DocumentLookupResult> {
  const session = await requirePermission("client:read_pii");
  await rateLimit(`lookup:${session.userId}`, { limit: 20, window: "1 m" });

  let result =
    documentType === "CEDULA" ? await documentGateway.lookupByCedula(documentNumber) : await documentGateway.lookupByRuc(documentNumber);
  let source = "external:sri";

  if (result.status === "NOT_FOUND") {
    result =
      documentType === "CEDULA"
        ? await documentFallbackGateway.lookupByCedula(documentNumber)
        : await documentFallbackGateway.lookupByRuc(documentNumber);
    source = "external:webservices_ec";
  }

  if (result.status === "FOUND") {
    await withOrganization(session.organizationId, (tx) =>
      audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "document.lookup",
        entityType: source,
        metadata: { documentNumber, documentType },
      }),
    );
  }

  return result;
}

/**
 * Autocompletar fecha de nacimiento desde la cédula (EcuadorAPI, consulta
 * paga, $0.01) — dispara junto con `lookupPersonByDocument` al perder foco
 * el campo "Documento" (ver `useDocumentLookup.ts`), solo cédula o los
 * primeros 10 dígitos de un RUC de persona natural (no existe para
 * Jurídica). Mismo permiso que el lookup de identidad: es un dato de PII.
 */
export async function lookupBirthDateByDocument(cedula: string): Promise<BirthDateLookupResult> {
  const session = await requirePermission("client:read_pii");
  await rateLimit(`lookup:${session.userId}`, { limit: 20, window: "1 m" });

  const result = await birthDateGateway.lookupBirthDate(cedula);

  if (result.status === "FOUND") {
    await withOrganization(session.organizationId, (tx) =>
      audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "document.birthdate_lookup",
        entityType: "external:ecuadorapi",
        metadata: { documentNumber: cedula },
      }),
    );
  }

  return result;
}

/**
 * Autocompletar marca/modelo/año/color del vehículo desde la placa
 * (EcuadorAPI, consulta paga) — dispara al perder foco el campo "Placa"
 * (ver `usePlateLookup.ts`). No es PII de cliente, así que el permiso es
 * el mismo que crear una cotización, no `client:read_pii`.
 */
export async function lookupVehicleByPlate(plate: string): Promise<VehiclePlateLookupResult> {
  const session = await requirePermission("quote:create");
  await rateLimit(`lookup:${session.userId}`, { limit: 20, window: "1 m" });

  const result = await plateGateway.lookupPlate(plate);

  if (result.status === "FOUND") {
    await withOrganization(session.organizationId, (tx) =>
      audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "vehicle.plate_lookup",
        entityType: "external:ecuadorapi",
        metadata: { plate },
      }),
    );
  }

  return result;
}

/**
 * Prellenado de catálogo marca/modelo de Equisuiza por placa — dispara al
 * perder foco "Placa" en "Nueva cotización"/"Editar cotización" SOLO
 * cuando SESA está entre las aseguradoras marcadas (ver
 * useEquisuizaVehicleLookup.ts). Nunca toca listas negras/antifraude —
 * ver equisuiza-quote.adapter.ts, es la misma consulta informativa que ya
 * usa "Obtener planes Equisuiza", suelta para poder llamarla antes de que
 * exista la cotización.
 */
export async function lookupEquisuizaVehicleByPlate(plate: string): Promise<
  EquisuizaLookupResult<{
    marca: string;
    modelo: string;
    codMarca: string;
    codModeloBase: string;
    codTipo: string | null;
    color: string | null;
    year: number | null;
    suggestedCommercialValueCents: number | null;
    precioPromedioCents: number | null;
  }>
> {
  const session = await requirePermission("quote:create");
  await rateLimit(`lookup:${session.userId}`, { limit: 20, window: "1 m" });
  // Tope de volumen por día, además del de por minuto — el patrón real de
  // abuso que le preocupa a Equisuiza (correo nov-2026: un broker fue
  // sorprendido scrapeando) es muchas placas/cédulas DISTINTAS en un día,
  // no ráfagas en un minuto.
  await rateLimit(`equisuiza-daily:${session.userId}`, { limit: 150, window: "24 h" });

  const result = await lookupEquisuizaVehicleCatalog(plate);

  if (result.status === "FOUND") {
    await withOrganization(session.organizationId, (tx) =>
      audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "vehicle.equisuiza_catalog_lookup",
        entityType: "external:equisuiza",
        metadata: { plate },
      }),
    );
  }

  return result;
}

/**
 * Homologación de marca+modelo contra el catálogo real de AIG — dispara al
 * perder foco Marca/Modelo SOLO cuando AIG está marcada (ver
 * useAigVehicleLookup.ts). Misma llamada que usa internamente
 * `AigQuoteAdapter`, suelta para poder llamarla antes de que exista la
 * cotización.
 */
export async function lookupAigVehicleCatalog(
  brand: string,
  model: string,
): Promise<
  | { status: "NOT_CONFIGURED" | "NOT_FOUND" }
  | { status: "ERROR"; message: string }
  | { status: "AMBIGUOUS"; candidates: AigVehicleCatalogCandidate[] }
  | ({ status: "FOUND" } & AigVehicleCatalogMatch)
> {
  const session = await requirePermission("quote:create");
  await rateLimit(`lookup:${session.userId}`, { limit: 20, window: "1 m" });

  if (!env.AIG_CORREO_USUARIO) return { status: "NOT_CONFIGURED" };

  const tokenResult = await generateAigToken();
  if (!tokenResult.ok) return { status: "ERROR", message: tokenResult.message };

  const resolution = await resolveAigVehicleCatalog(tokenResult.token, brand, model);
  if (resolution.status === "NOT_FOUND") return { status: "NOT_FOUND" };
  if (resolution.status === "AMBIGUOUS") return { status: "AMBIGUOUS", candidates: resolution.candidates };

  await withOrganization(session.organizationId, (tx) =>
    audit(tx, {
      organizationId: session.organizationId,
      userId: session.userId,
      action: "vehicle.aig_catalog_lookup",
      entityType: "external:aig",
      metadata: { brand, model },
    }),
  );

  return { status: "FOUND", ...resolution.match };
}

/**
 * Datos que Equisuiza ya tiene resueltos para este cliente (identidad,
 * ciudad, dirección, estado civil/género en texto) — dispara al perder
 * foco "Documento" SOLO cuando SESA está marcada (ver
 * useEquisuizaClientLookup.ts). Es PII de un tercero, mismo permiso que
 * `lookupPersonByDocument`.
 */
export async function lookupEquisuizaClientByDocument(documentNumber: string): Promise<
  EquisuizaLookupResult<{
    codEstadoCivil: number;
    firstName: string | null;
    lastName: string | null;
    birthDate: string | null;
    city: string | null;
    address: string | null;
    maritalStatus: "CASADO" | "DIVORCIADO" | "SOLTERO" | "UNION_DE_HECHO" | "VIUDO" | null;
    gender: "MASCULINO" | "FEMENINO" | null;
  }>
> {
  const session = await requirePermission("client:read_pii");
  await rateLimit(`lookup:${session.userId}`, { limit: 20, window: "1 m" });
  await rateLimit(`equisuiza-daily:${session.userId}`, { limit: 150, window: "24 h" });

  const result = await lookupEquisuizaClientInfo(documentNumber);

  if (result.status === "FOUND") {
    await withOrganization(session.organizationId, (tx) =>
      audit(tx, {
        organizationId: session.organizationId,
        userId: session.userId,
        action: "client.equisuiza_lookup",
        entityType: "external:equisuiza",
        metadata: { documentNumber },
      }),
    );
  }

  return result;
}
