import { bigint, boolean, date, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, organizationId, timestamps } from "./_helpers";
import {
  documentTypeEnum,
  fuelTypeEnum,
  genderEnum,
  insuredRelationEnum,
  maritalStatusEnum,
  personTypeEnum,
  regionEnum,
  vehicleTypeEnum,
} from "./enums";
import { users } from "./identity";

/** 🏢 Persona natural o jurídica. Equivale a "DATOS" en `DATOS VH` del Excel. */
export const clients = pgTable("clients", {
  id: id(),
  organizationId: organizationId(),
  personType: personTypeEnum("person_type").notNull(),
  // Nulo solo en Salud, cuando el cliente se cotizó sin cédula (pedido de
  // Delta, 17-nov: "Asistencia Médica" no la exige, a diferencia de Autos,
  // donde sigue siendo obligatoria) — ese cliente se identifica por
  // nombre+fecha de nacimiento (ver clientRepository.findByNameAndBirthDate).
  documentType: documentTypeEnum("document_type"),
  documentNumber: text("document_number"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  businessName: text("business_name"),
  // Solo persona natural — DATOS VH!D14 (nacimiento), D16 (estado civil), H12 (género).
  birthDate: date("birth_date"),
  maritalStatus: maritalStatusEnum("marital_status"),
  gender: genderEnum("gender"),
  email: text("email"),
  phone: text("phone"),
  // Lo exige Equisuiza (integración API) para `aseg_direccion`/`aseg_ciudad`
  // del paso e) Antifraude — ver equisuiza-request-builder.ts. Opcionales:
  // solo se piden en el formulario cuando esa aseguradora participa.
  city: text("city"),
  address: text("address"),
  // Código de estado civil que Equisuiza ya resuelve para ESTE cliente
  // puntual (consultarInformacion) — se prellena al perder foco "Documento"
  // si Equisuiza participa (ver useEquisuizaClientLookup.ts), y se reusa al
  // "Obtener planes" para no repetir esa llamada (equisuiza-quote.adapter.ts
  // también la resuelve sola si esto viene vacío — ver DEFAULT_COD_ESTADO_CIVIL).
  equisuizaCodEstadoCivil: integer("equisuiza_cod_estado_civil"),
  source: text("source"), // FUENTE del Excel
  // EJECUTIVO del Excel (DATOS VH!D8) — ya no es asignable: desde que se
  // agregó VENDEDOR (abajo), este campo es puramente de auditoría, siempre
  // el usuario autenticado que cargó la cotización, oculto en el formulario.
  executive: text("executive"),
  // Quién de Delta gestionó/vendió la venta, no necesariamente el mismo
  // usuario autenticado que cargó la cotización (eso es `executive`) —
  // ADMIN/SUPERVISOR lo asignan libremente, Agente elige de la lista de
  // usuarios activos del ramo, Freelance queda fijo a su propio nombre.
  vendor: text("vendor"),
  assignedAgentId: uuid("assigned_agent_id").references(() => users.id),
  // ARCO — Cancelación/Oposición (ARCHITECTURE.md §14). `isAnonymized` no
  // borra la fila (pólizas/siniestros ligados exigen retención legal) — ver
  // arcoService.anonymizeClient() para qué campos sí se redactan.
  isAnonymized: boolean("is_anonymized").notNull().default(false),
  anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
  marketingOptOut: boolean("marketing_opt_out").notNull().default(false),
  ...timestamps,
});

/** 🏢 Un vehículo del cliente — soporta RIESGO 1..4 vía quote_risks. */
export const vehicles = pgTable("vehicles", {
  id: id(),
  organizationId: organizationId(),
  clientId: uuid("client_id")
    .notNull()
    .references(() => clients.id),
  plate: text("plate").notNull(),
  brand: text("brand").notNull(),
  model: text("model").notNull(),
  year: integer("year").notNull(),
  bodyType: text("body_type").notNull(), // LIVIANO | PICKUP (EXCEL-AUDIT.md §2.1) — derivado de vehicleType, ver abajo
  // Carrocería real (Hatchback/Sedán/Coupé/Station Wagon/Pickup/Jeep) — lo
  // exige Equisuiza (integración API, ver equisuiza-quote.adapter.ts).
  // Nullable: vehículos de antes de esta columna no lo tienen, y sin dato
  // real esa aseguradora simplemente no se autocotiza para ese riesgo.
  vehicleType: vehicleTypeEnum("vehicle_type"),
  // Lo exige AIG (integración API, ver aig-quote.adapter.ts) — mismo criterio
  // de nullable que vehicleType arriba.
  fuelType: fuelTypeEnum("fuel_type"),
  color: text("color"),
  chassis: text("chassis"),
  commercialValueCents: bigint("commercial_value_cents", { mode: "number" }).notNull(),
  extrasValueCents: bigint("extras_value_cents", { mode: "number" }).notNull().default(0),
  hasTracker: boolean("has_tracker").notNull().default(false), // afecta deducible de robo
  city: text("city"),
  // 24 provincias reales de Ecuador (catálogo INEC, ver
  // domains/lookup/cedula.validator.ts) — selector, no texto libre como
  // `city`, porque a diferencia de la ciudad sí hay una lista cerrada y
  // estable que vale la pena ofrecer.
  province: text("province"),
  // Catálogo interno de marca/modelo resuelto por placa (datosVehiculo) —
  // null = no resuelto todavía, o Equisuiza no tiene esta placa registrada.
  // Prellenado al perder foco "Placa" (useEquisuizaVehicleLookup.ts) cuando
  // Equisuiza participa; reusado al "Obtener planes" para saltarse esa
  // llamada (equisuiza-quote.adapter.ts la resuelve sola si viene vacío).
  equisuizaCodMarca: text("equisuiza_cod_marca"),
  equisuizaCodModeloBase: text("equisuiza_cod_modelo_base"),
  // `cod_tipo` real de Equisuiza para ESTE vehículo puntual (datosVehiculo) —
  // distinto de nuestro propio `vehicleType` (6 opciones, elegidas por el
  // agente): sirve para detectar vehículos pesados/motos que Equisuiza no
  // cotiza aunque el agente haya forzado el tipo más parecido de los 6 que
  // ofrecemos (confirmado contra staging: un camión real da cod_tipo "84",
  // que no es ninguno de los 6 permitidos — ver EQUISUIZA_VEHICLE_TYPE_CODE).
  equisuizaCodTipo: text("equisuiza_cod_tipo"),
  // `preciopromedio` de Equisuiza (centavos) — NO `precioventa`: confirmado
  // 2026-12-11 comparando contra el portal real de Equisuiza (capturas de
  // David), el rango ±15%/MIN/MAX que ellos muestran coincide exacto con
  // `preciopromedio`, no con `precioventa`. Se cachea para no tener que
  // volver a llamar "Información de Vehículo" al validar la tolerancia en
  // "Obtener planes" (ese llamado no se repite si ya está resuelto).
  equisuizaPrecioPromedioCents: bigint("equisuiza_precio_promedio_cents", { mode: "number" }),
  // Homologación de marca+modelo contra el catálogo real de AIG
  // (resolveAigVehicleCatalog) — mismo criterio: prellenado al perder foco
  // Marca/Modelo (useAigVehicleLookup.ts), reusado al "Obtener planes AIG".
  aigMarCodigoCore: integer("aig_mar_codigo_core"),
  aigModCodigoCore: integer("aig_mod_codigo_core"),
  aigCodTipoVehiculo: integer("aig_cod_tipo_vehiculo"),
  aigClase: text("aig_clase"),
  ...timestamps,
});

/**
 * 🏢 FUENTE del Excel (`INFO GENERAL!T15:T43`, confirmado como el rango
 * real de la validación de datos de `DATOS VH!H14` — no el segundo bloque
 * `T50:T62`, que tiene el mismo encabezado pero ninguna validación lo usa)
 * — quién trajo al cliente. Es tenant-scoped y no un catálogo 🌐 como
 * `vehicleBrands`: es la nómina propia de Delta, no algo que otro tenant
 * de Cotizador Delta Seguros deba ver. `clients.source` se queda como texto libre
 * (soporta "Otra") — esta tabla es solo el catálogo cerrado que alimenta
 * el selector, igual que `vehicleBrands` alimenta el de Marca.
 */
export const quoteSources = pgTable(
  "quote_sources",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    displayOrder: integer("display_order").notNull().default(0),
  },
  (t) => [uniqueIndex("quote_sources_org_name_idx").on(t.organizationId, t.name)],
);

/**
 * 🏢 EJECUTIVO del Excel (`DATOS VH!D8`, lista `INFO GENERAL!$Y$15:$Y$19`)
 * — distinto de FUENTE (confirmado en ARCHITECTURE.md §24/§26: son dos
 * dropdowns reales y separados, no uno redundante con el otro). Mismo
 * criterio que `quoteSources`: tenant-scoped, no un catálogo global.
 * `clients.executive` se queda como texto libre (soporta "Otra").
 */
export const quoteExecutives = pgTable(
  "quote_executives",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    displayOrder: integer("display_order").notNull().default(0),
  },
  (t) => [uniqueIndex("quote_executives_org_name_idx").on(t.organizationId, t.name)],
);

/**
 * 🏢 Catálogo de VENDEDOR — gente que vende pero nunca va a tener cuenta
 * propia en el Cotizador (referidos, externos sin login). ADMIN/SUPERVISOR
 * (`quote:assign_vendor`, texto libre) crece esta lista sola la primera
 * vez que escriben un nombre nuevo (ver ensureExists más abajo y
 * resolveVendor en vendor-assignment.ts); Agente (`quote:select_vendor`)
 * elige de acá. A diferencia de EJECUTIVO/FUENTE, esto NO reemplaza a los
 * usuarios reales del sistema como fuente de "Vendedor" — los complementa:
 * un Agente real sigue apareciendo porque también puede vender, pero un
 * externo sin cuenta ya no se pierde la próxima vez (pedido 17-nov,
 * encontrado por el usuario: "esos vendedores no se quedan registrados").
 */
export const quoteVendors = pgTable(
  "quote_vendors",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    displayOrder: integer("display_order").notNull().default(0),
  },
  (t) => [uniqueIndex("quote_vendors_org_name_idx").on(t.organizationId, t.name)],
);

/** 🏢 Grupo familiar de salud — titular + dependientes. */
export const insuredGroups = pgTable("insured_groups", {
  id: id(),
  organizationId: organizationId(),
  clientId: uuid("client_id")
    .notNull()
    .references(() => clients.id),
  region: regionEnum("region").notNull(),
  ...timestamps,
});

/** 🏢 Cada persona del grupo — edad y sexo son la clave de la tarifa de salud (EXCEL-AUDIT.md §2.3). */
export const insuredMembers = pgTable("insured_members", {
  id: id(),
  organizationId: organizationId(),
  groupId: uuid("group_id")
    .notNull()
    .references(() => insuredGroups.id),
  relation: insuredRelationEnum("relation").notNull(),
  age: integer("age").notNull(),
  gender: genderEnum("gender").notNull(),
  birthDate: date("birth_date"),
});
