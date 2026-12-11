import type { Db } from "@/db";
import { clientRepository, type NewClient } from "../repositories/client.repository";
import { editableClientUpdates } from "./client-updates";
import { dollarsToCents } from "@/domains/shared/money";
import type { NewAutoQuoteInput, VehicleRiskInput } from "../schemas/client.schema";

/**
 * Orquesta cliente + vehículo(s). Si ya existe un cliente con ese
 * documento (RENOVACIÓN, o el mismo cliente cotizando otro vehículo) no
 * lo duplica — lo reutiliza (ver upsertByDocument) y solo agrega el/los
 * vehículo(s) nuevo(s).
 *
 * `vehicles` puede traer 1 a 4 entradas — Riesgo 1..4 del Excel
 * (EXCEL-AUDIT.md §5, `quote_risks.risk_number`). Se crea un vehículo por
 * cada una, en el mismo orden — `quoteService.createAutoQuote` arma un
 * `quote_risk` por cada vehículo devuelto acá.
 */
export const clientService = {
  /**
   * Cliente por cédula/RUC: si ya existe (renovación, otro vehículo, otro
   * ramo) se reutiliza y se actualiza con lo que el ejecutivo digitó ahora,
   * que es lo que sale en la portada de la cotización.
   */
  async upsertByDocument(tx: Db, data: NewClient & { documentNumber: string }) {
    const existing = await clientRepository.findByDocument(tx, data.documentNumber);
    if (!existing) return clientRepository.create(tx, data);

    const updates = editableClientUpdates(data);
    if (!Object.keys(updates).length) return existing;
    await clientRepository.update(tx, existing.id, updates);
    return { ...existing, ...updates };
  },

  /**
   * Mismo patrón que upsertByDocument, para cuando no hay cédula (Salud,
   * ver findByNameAndBirthDate) — `birthDate` es obligatorio acá porque es
   * la clave de reutilización; `upsertHealthClient` (health-quote.actions.ts)
   * solo llama esto cuando sí hay fecha exacta del titular.
   */
  async upsertByNameAndBirthDate(tx: Db, data: NewClient & { firstName: string; lastName: string; birthDate: string }) {
    const existing = await clientRepository.findByNameAndBirthDate(tx, data.firstName, data.lastName, data.birthDate);
    if (!existing) return clientRepository.create(tx, data);

    const updates = editableClientUpdates(data);
    if (!Object.keys(updates).length) return existing;
    await clientRepository.update(tx, existing.id, updates);
    return { ...existing, ...updates };
  },

  /**
   * Edición de un cliente de Salud ya identificado por la cotización
   * (`quote.clientId`), sin cédula nueva que buscar — nunca falla por falta
   * de fecha de nacimiento exacta, a diferencia de upsertByNameAndBirthDate
   * (esa sí la necesita porque busca "a ciegas" por nombre+fecha).
   */
  async updateClientById(tx: Db, clientId: string, data: Partial<NewClient>) {
    const existing = await clientRepository.findById(tx, clientId);
    if (!existing) throw new Error("Cliente no encontrado");

    const updates = editableClientUpdates(data);
    if (!Object.keys(updates).length) return existing;
    await clientRepository.update(tx, clientId, updates);
    return { ...existing, ...updates };
  },

  async createClientWithVehicles(
    tx: Db,
    organizationId: string,
    agentId: string,
    input: Pick<
      NewAutoQuoteInput,
      | "personType"
      | "documentType"
      | "documentNumber"
      | "firstName"
      | "lastName"
      | "businessName"
      | "birthDate"
      | "maritalStatus"
      | "gender"
      | "email"
      | "phone"
      | "city"
      | "address"
      | "equisuizaCodEstadoCivil"
      | "executive"
      | "vendor"
    > & { vehicles: VehicleRiskInput[] },
  ) {
    const client = await clientService.upsertByDocument(tx, {
      organizationId,
      personType: input.personType,
      documentType: input.documentType,
      documentNumber: input.documentNumber,
      firstName: input.firstName,
      lastName: input.lastName,
      businessName: input.businessName,
      birthDate: input.birthDate,
      maritalStatus: input.maritalStatus,
      gender: input.gender,
      email: input.email || undefined,
      phone: input.phone,
      city: input.city,
      address: input.address,
      equisuizaCodEstadoCivil: input.equisuizaCodEstadoCivil,
      executive: input.executive,
      vendor: input.vendor,
      assignedAgentId: agentId,
    });

    const vehicles = [];
    for (const v of input.vehicles) {
      const vehicle = await clientRepository.createVehicle(tx, {
        organizationId,
        clientId: client.id,
        plate: v.plate.toUpperCase(),
        brand: v.brand,
        model: v.model,
        year: v.year,
        bodyType: v.bodyType,
        vehicleType: v.vehicleType,
        fuelType: v.fuelType,
        color: v.color,
        commercialValueCents: dollarsToCents(v.commercialValueDollars),
        extrasValueCents: dollarsToCents(v.extrasValueDollars),
        hasTracker: v.hasTracker,
        city: v.city,
        province: v.province,
        equisuizaCodMarca: v.equisuizaCodMarca,
        equisuizaCodModeloBase: v.equisuizaCodModeloBase,
        equisuizaCodTipo: v.equisuizaCodTipo,
        equisuizaPrecioPromedioCents: v.equisuizaPrecioPromedioCents,
        aigMarCodigoCore: v.aigMarCodigoCore,
        aigModCodigoCore: v.aigModCodigoCore,
        aigCodTipoVehiculo: v.aigCodTipoVehiculo,
        aigClase: v.aigClase,
      });
      vehicles.push(vehicle);
    }

    return { client, vehicles };
  },

  /**
   * Corrige cliente + vehículo(s) de una cotización ya creada
   * (ver updateAutoQuote en quote.actions.ts). A diferencia de
   * createClientWithVehicles, acá los vehículos ya existen — se actualizan
   * en el lugar (mismo id), nunca se crean filas nuevas. Si el documento
   * cambió a uno de otro cliente, `upsertByDocument` repunta a ese cliente
   * (o crea uno nuevo) — quien llama es responsable de repuntar
   * `quotes.clientId` al `client.id` devuelto acá.
   */
  async editClientAndVehicles(
    tx: Db,
    organizationId: string,
    input: Pick<
      NewAutoQuoteInput,
      | "personType"
      | "documentType"
      | "documentNumber"
      | "firstName"
      | "lastName"
      | "businessName"
      | "birthDate"
      | "maritalStatus"
      | "gender"
      | "email"
      | "phone"
      | "city"
      | "address"
      | "equisuizaCodEstadoCivil"
      | "executive"
      | "vendor"
    > & { assignedAgentId: string; vehicles: Array<VehicleRiskInput & { vehicleId: string | null }> },
  ) {
    const client = await clientService.upsertByDocument(tx, {
      organizationId,
      personType: input.personType,
      documentType: input.documentType,
      documentNumber: input.documentNumber,
      firstName: input.firstName,
      lastName: input.lastName,
      businessName: input.businessName,
      birthDate: input.birthDate,
      maritalStatus: input.maritalStatus,
      gender: input.gender,
      email: input.email || undefined,
      phone: input.phone,
      city: input.city,
      address: input.address,
      equisuizaCodEstadoCivil: input.equisuizaCodEstadoCivil,
      executive: input.executive,
      vendor: input.vendor,
      assignedAgentId: input.assignedAgentId,
    });

    // `vehicleId` nulo = riesgo agregado al editar (antes no existía) —
    // se crea en vez de actualizar. El vehicleId final de cada posición se
    // devuelve en el mismo orden para que quien llama arme/borre los
    // `quote_risks` que correspondan (ver updateAutoQuote en
    // quote.actions.ts, que es quien decide cuántos riesgos quedan).
    const vehicleIds: string[] = [];
    for (const v of input.vehicles) {
      if (v.vehicleId) {
        await clientRepository.updateVehicle(tx, v.vehicleId, {
          clientId: client.id,
          plate: v.plate.toUpperCase(),
          brand: v.brand,
          model: v.model,
          year: v.year,
          bodyType: v.bodyType,
          vehicleType: v.vehicleType,
          fuelType: v.fuelType,
          color: v.color,
          commercialValueCents: dollarsToCents(v.commercialValueDollars),
          extrasValueCents: dollarsToCents(v.extrasValueDollars),
          hasTracker: v.hasTracker,
          city: v.city,
          province: v.province,
          equisuizaCodMarca: v.equisuizaCodMarca,
          equisuizaCodModeloBase: v.equisuizaCodModeloBase,
          equisuizaCodTipo: v.equisuizaCodTipo,
          equisuizaPrecioPromedioCents: v.equisuizaPrecioPromedioCents,
          aigMarCodigoCore: v.aigMarCodigoCore,
          aigModCodigoCore: v.aigModCodigoCore,
          aigCodTipoVehiculo: v.aigCodTipoVehiculo,
          aigClase: v.aigClase,
        });
        vehicleIds.push(v.vehicleId);
      } else {
        const vehicle = await clientRepository.createVehicle(tx, {
          organizationId,
          clientId: client.id,
          plate: v.plate.toUpperCase(),
          brand: v.brand,
          model: v.model,
          year: v.year,
          bodyType: v.bodyType,
          vehicleType: v.vehicleType,
          fuelType: v.fuelType,
          color: v.color,
          commercialValueCents: dollarsToCents(v.commercialValueDollars),
          extrasValueCents: dollarsToCents(v.extrasValueDollars),
          hasTracker: v.hasTracker,
          city: v.city,
          province: v.province,
          equisuizaCodMarca: v.equisuizaCodMarca,
          equisuizaCodModeloBase: v.equisuizaCodModeloBase,
          equisuizaCodTipo: v.equisuizaCodTipo,
          equisuizaPrecioPromedioCents: v.equisuizaPrecioPromedioCents,
          aigMarCodigoCore: v.aigMarCodigoCore,
          aigModCodigoCore: v.aigModCodigoCore,
          aigCodTipoVehiculo: v.aigCodTipoVehiculo,
          aigClase: v.aigClase,
        });
        vehicleIds.push(vehicle.id);
      }
    }

    return { client, vehicleIds };
  },
};
