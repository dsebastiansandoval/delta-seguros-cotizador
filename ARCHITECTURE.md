# Cotizador Delta Seguros — Arquitectura y Guía de Desarrollo

> Documento operativo. Es la fuente de verdad para el desarrollo: estructura, esquema de datos, convenciones y seguridad. Se actualiza al cerrar cada fase.

- **Producto:** Cotizador Delta Seguros — cotizador comparativo para agentes de un broker de seguros.
- **Plataforma:** Web responsive (Next.js App Router). No hay app nativa en el alcance.
- **Reemplaza:** `COTIZADOR DELTA.xlsm` (30 hojas, macros VBA).
- **Usuarios:** agentes/ejecutivos del broker. **No es un portal público de clientes.**
- **Cliente inicial:** Delta Seguros. **Horizonte de negocio:** el producto se planea arrendar a otros brokers como SaaS — la arquitectura se diseña multi-tenant desde Fase 1 (§1b), no como algo que se agrega después.

---

## 1. Stack

| Capa | Elección | Nota |
|---|---|---|
| Framework | Next.js 16 (App Router, Server Components) | RSC por defecto; `"use client"` solo en hojas interactivas |
| Lenguaje | TypeScript `strict: true` | `noUncheckedIndexedAccess` activo |
| UI | Tailwind CSS + shadcn/ui | Tokens de marca Delta (§7) |
| DB | PostgreSQL 16 | Fuente de verdad transaccional |
| ORM | Drizzle ORM | SQL-first, migraciones versionadas en repo |
| Cache/colas | Redis (Upstash) | Rate limiting, cache de tasas, sesiones de cotización |
| Auth | Auth.js v5 (NextAuth) | Microsoft Entra ID + Google + Email (magic link) |
| Validación | Zod | Un solo esquema compartido cliente/servidor |
| PDF | React-PDF (`@react-pdf/renderer`) en Server Action | Genera la carátula |
| Tests | Vitest + Playwright | Dominio con Vitest; flujo de cotización con Playwright |

> **Nota Next.js 16:** el archivo de interceptación de requests (guard de sesión, RBAC por ruta, headers de CSP) se llama **`proxy.ts`** con función exportada `proxy`, no `middleware.ts`/`middleware` — Next.js 16 renombró la convención y corre siempre en runtime `nodejs` (ya no en `edge`). Verificado contra los docs versionados que trae instalado `node_modules/next/dist/docs/` — no asumido de memoria.
>
> **Nota Auth.js v5:** `Session` se declara en `@auth/core/types`, no en `next-auth` (que solo lo re-exporta) — pero incluso augmentando el módulo correcto, la fusión de tipos no aplicó de forma confiable en este proyecto (`Session extends DefaultSession {}` con cuerpo propio vacío). Se resolvió centralizando la sesión en `getAppSession()` (`src/lib/auth.ts`) — un solo cast, documentado, en un solo lugar — en vez de perseguir el caso límite de TypeScript. Cualquier código nuevo que necesite `organizationId`/`userId` de la sesión usa ese helper, nunca `auth()` crudo.

**Por qué este stack soporta las APIs futuras (Fase 4):** la capa de aseguradoras se define como un *puerto* (`InsurerGateway`). En Fase 1 el adaptador es `ManualRateAdapter` (lee tasas de la BD); en Fase 4 se agregan `AigApiAdapter`, `ZurichApiAdapter`, etc. implementando la misma interfaz. **Ningún componente ni servicio de cotización cambia** cuando se conecta una API real — solo se registra otro adaptador. Ver §5.

---

## 1b. Multi-tenencia — se construye desde Fase 1

Confirmaste que a futuro se arrienda a otros brokers. Esto **no se puede agregar después sin reescribir el esquema completo** — cada tabla de negocio necesita saber de qué broker es el dato desde el día uno, o la migración posterior implica tocar cada fila de cada tabla y auditar cada query en busca de fugas entre clientes. Se construye ahora, aunque el único inquilino por un buen tiempo sea Delta.

### Estrategia: una sola base de datos, `organization_id` + Row-Level Security de Postgres

No uso base de datos separada ni schema separado por broker. Con un equipo de una persona y el volumen de datos de una correduría (miles de cotizaciones, no millones), esa separación solo agrega costo operativo — N migraciones, N backups, N pools de conexión — sin comprarte una garantía de aislamiento que RLS no te dé ya.

**Cómo funciona la garantía:** cada tabla de negocio lleva `organization_id`. Postgres tiene una política RLS que dice, literalmente, "esta fila solo es visible si `organization_id` = el tenant de la sesión actual". Esa política vive **en la base de datos**, no en el código de la aplicación — un bug en un Server Action que olvide filtrar por tenant no puede filtrar datos de otro broker, porque Postgres los rechaza antes de que lleguen a la app. Es la diferencia entre "confiar en que cada query esté bien escrita" y "que sea estructuralmente imposible escribirla mal".

```sql
-- Se activa una vez por tabla de negocio
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON clients
  USING (organization_id = current_setting('app.current_org_id')::uuid);
```

```ts
// Cada request de un agente autenticado fija el tenant antes de cualquier query.
// No hay forma de "olvidarlo" porque vive en el middleware de sesión, no en cada handler.
//
// OJO: `SET LOCAL x = $1` no es SQL válido — Postgres solo acepta literales
// ahí, no parámetros (bug real, encontrado probando el flujo completo en el
// navegador). set_config(name, value, is_local) sí acepta parámetros;
// is_local=true es el equivalente exacto de SET LOCAL.
await db.execute(sql`SELECT set_config('app.current_org_id', ${session.organizationId}, true)`);
```

### Qué es del tenant y qué es compartido

| Dato | ¿Tenant-scoped? | Razón |
|---|---|---|
| `organizations` (el broker mismo) | — es el tenant | id, nombre, subdominio, marca (logo/colores para white-label), plan |
| `insurers` (catálogo de aseguradoras reales), `coverages` (catálogo de coberturas) | ❌ Compartido | AIG, Zurich, etc. son las mismas para cualquier broker ecuatoriano — no tiene sentido que cada tenant las recree |
| `rate_tables`, `rate_rules`, `deductible_rules`, `insurer_coverages` | ✅ Tenant-scoped, con modo plantilla — ver abajo | Cada broker tiene **tasas y comisiones negociadas distintas** con la misma aseguradora |
| `clients`, `vehicles`, `quotes`, `quote_risks`, `quote_options`, `policies`, `commissions`, `claims`, `consents`, `audit_logs` | ✅ Tenant-scoped, sin excepción | Cartera de cada broker, aislada por completo |
| `organization_integrations` (SoftSeguros y futuros sistemas externos) | ✅ Tenant-scoped | Ver §5b — esto es justo lo que resuelve tu requisito de que sea opcional |

### `rate_tables` como plantilla — confirmado que sí

Las tasas y comisiones de Delta con cada aseguradora **sí pueden servir de referencia para acelerar el onboarding de un broker nuevo**. No las comparto en vivo entre tenants (un tenant nunca debe cotizar en producción con la tasa negociada de otro — cada broker tiene su propio acuerdo comercial con la aseguradora); lo que se comparte es la **plantilla**, que el tenant nuevo clona a su propia tabla y confirma/ajusta antes de usarla.

```
rate_tables
  id
  organization_id       → dueño real de la fila (siempre tenant-scoped, sin excepción)
  visibility             'PRIVATE' (default) | 'TEMPLATE' — el PLATFORM_ADMIN marca cuáles de Delta son visibles como plantilla
  cloned_from_id          nullable, FK a otra rate_tables — trazabilidad de "de qué plantilla vino"
  is_confirmed            boolean, default false en las clonadas — bloquea su uso en cotizaciones reales hasta que el tenant la revisa
  ...
```

La política RLS necesita la excepción explícita, no un simple `organization_id = tenant`:

```sql
CREATE POLICY tenant_isolation_with_templates ON rate_tables
  USING (
    organization_id = current_setting('app.current_org_id')::uuid
    OR visibility = 'TEMPLATE'          -- lectura entre tenants, solo para plantillas
  )
  WITH CHECK (organization_id = current_setting('app.current_org_id')::uuid);  -- escribir sigue 100% aislado
```

`WITH CHECK` es la parte que importa: un tenant puede **leer** una plantilla de otro (para clonarla), pero jamás puede **escribir** fuera de su propio `organization_id` — el `USING` relaja la lectura, el `WITH CHECK` no relaja nada en la escritura. `rate_rules`/`deductible_rules` heredan la visibilidad de su `rate_table` padre en vez de duplicar el campo.

### RBAC con tenant

Se agrega un rol por encima de los que ya existían (`ADMIN`/`SUPERVISOR`/`AGENTE`/`LECTOR`, que ahora quedan **dentro** de una organización):

| Rol | Alcance |
|---|---|
| `PLATFORM_ADMIN` | Tu equipo. Cross-tenant: crea/gestiona brokers, ve todos los `organization_integrations`, administra el catálogo compartido de aseguradoras |
| `ADMIN` (por tenant) | Todo dentro de **su** organización |
| `SUPERVISOR` / `AGENTE` / `LECTOR` | Igual que en §8.4, pero ya implícitamente acotado a una organización |

### Costo de hacerlo ahora vs. después

Diseñar `organization_id` + RLS desde Fase 1 agrega trabajo real (no es gratis), pero es una fracción de lo que costaría retrofitarlo cuando ya haya datos reales de Delta en producción y un segundo broker esperando. Lo incorporo al alcance de Fase 1 sin tocar el resto del plan — si quieres que recalcule el número, lo hago, pero no es la prioridad de esta conversación.

---

## 2. Principios de código (obligatorios)

- **DDD** — La lógica de negocio vive en `src/domains/<dominio>/`, nunca en componentes. Los componentes delegan.
- **Clean Architecture** — Componentes = presentación. Servicios = negocio + acceso a datos. La dirección de dependencia siempre apunta hacia adentro: `app/ → domains/services → domains/repositories → db`. El dominio **no importa** nada de `app/` ni de React.
- **DRY** — Sin duplicación. **Sin métodos wrapper** (`getClientById` que solo llama a `repo.findById` no existe: se llama al repo). Soluciones genéricas parametrizadas.
- **Responsabilidad única** — Un propósito por clase/método.

### Traducción del principio "public readonly" a React

> El principio original (`servicios public readonly para acceso directo desde el template`) viene de Angular con DI. **Equivalente aquí:** los Server Components invocan las funciones del servicio de dominio directamente, sin capa intermedia de "controlador" ni wrappers de API.

```tsx
// ✅ Server Component llama al servicio directamente. Sin wrapper, sin fetch interno.
import { quoteService } from "@/domains/quoting/services/quote.service";

export default async function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const quote = await quoteService.getComparison(id); // acceso directo
  return <ComparisonTable data={quote} />;
}
```

```tsx
// ❌ Prohibido: componente con lógica de negocio
export default async function QuotePage() {
  const rows = await db.select().from(quotes);           // acceso a datos en componente
  const prima = rows[0].neta * 1.035 * 1.005 * 1.15;     // regla de negocio en componente
}
```

**Regla dura:** si aparece un cálculo de prima, impuesto o comparación fuera de `src/domains/`, es un bug de arquitectura.

---

## 3. Estructura de carpetas

```
delta-check/
├─ src/
│  ├─ app/                                  # SOLO routing + presentación
│  │  ├─ (auth)/
│  │  │  ├─ login/page.tsx
│  │  │  └─ consent/page.tsx                # aceptación de políticas (§8)
│  │  ├─ (dashboard)/
│  │  │  ├─ layout.tsx                      # shell + guard de sesión
│  │  │  ├─ page.tsx                        # resumen / KPIs
│  │  │  ├─ cotizar/
│  │  │  │  ├─ autos/
│  │  │  │  │  ├─ page.tsx                  # paso 1: datos
│  │  │  │  │  └─ [quoteId]/comparar/page.tsx
│  │  │  │  └─ salud/…
│  │  │  ├─ cartera/                        # emisiones, pendientes, canceladas
│  │  │  ├─ comisiones/
│  │  │  ├─ siniestros/
│  │  │  └─ admin/                          # solo ADMIN: usuarios, tasas, aseguradoras
│  │  ├─ api/
│  │  │  ├─ auth/[...nextauth]/route.ts
│  │  │  └─ webhooks/insurers/[slug]/route.ts   # Fase 4
│  │  └─ layout.tsx
│  │
│  ├─ domains/                              # ⬅ TODA la lógica de negocio
│  │  ├─ shared/
│  │  │  ├─ money.ts                        # dinero en centavos (bigint). Nunca float.
│  │  │  ├─ result.ts                       # Result<T,E>, sin excepciones para flujo esperado
│  │  │  └─ audit.ts
│  │  ├─ identity/                          # usuarios, roles, permisos
│  │  │  ├─ services/rbac.service.ts
│  │  │  └─ repositories/user.repository.ts
│  │  ├─ clients/                           # cliente, vehículo, grupo familiar
│  │  ├─ catalog/                           # aseguradoras, coberturas, tasas
│  │  │  ├─ services/rate.service.ts
│  │  │  └─ repositories/rate.repository.ts
│  │  ├─ quoting/                           # ⬅ núcleo
│  │  │  ├─ services/
│  │  │  │  ├─ quote.service.ts             # orquesta la cotización
│  │  │  │  ├─ premium.calculator.ts        # prima neta → impuestos → total
│  │  │  │  └─ comparison.service.ts        # ranking / mejor opción
│  │  │  ├─ gateways/                       # puerto + adaptadores (§5)
│  │  │  │  ├─ insurer.gateway.ts           # interfaz
│  │  │  │  ├─ manual.adapter.ts            # Fase 1
│  │  │  │  └─ api/                         # Fase 4: aig.adapter.ts, zurich.adapter.ts…
│  │  │  └─ schemas/quote.schema.ts         # Zod, compartido cliente/servidor
│  │  ├─ policies/                          # emisión, cartera, cancelaciones
│  │  ├─ commissions/
│  │  └─ claims/                            # siniestros
│  │
│  ├─ components/                           # presentación pura, sin lógica de negocio
│  │  ├─ ui/                                # shadcn
│  │  └─ quoting/ComparisonTable.tsx
│  ├─ actions/                              # Server Actions: validan (Zod) → llaman servicio → revalidan
│  ├─ db/
│  │  ├─ schema/                            # Drizzle: un archivo por agregado
│  │  ├─ migrations/
│  │  └─ index.ts
│  └─ lib/
│     ├─ auth.ts                            # Auth.js config
│     ├─ rate-limit.ts
│     └─ env.ts                             # Zod sobre process.env; falla al build si falta algo
├─ e2e/
└─ drizzle.config.ts
```

---

## 4. Esquema lógico de base de datos

Convenciones: `snake_case`; PK `id uuid default gen_random_uuid()`; `created_at/updated_at timestamptz`; **dinero en `bigint` (centavos USD)**, jamás `float`; borrado lógico con `deleted_at` en entidades de negocio.

### 4.1 Diagrama de relaciones

```mermaid
erDiagram
    organizations ||--o{ users : emplea
    organizations ||--o{ clients : posee_cartera
    organizations ||--o{ rate_tables : negocia
    organizations ||--o{ organization_integrations : configura
    users ||--o{ user_roles : tiene
    roles ||--o{ user_roles : asignado
    roles ||--o{ role_permissions : concede
    users ||--o{ quotes : crea
    clients ||--o{ vehicles : posee
    clients ||--o{ insured_groups : titular_de
    insured_groups ||--o{ insured_members : incluye
    clients ||--o{ quotes : solicita
    quotes ||--o{ quote_risks : contiene
    quote_risks ||--o{ quote_options : cotiza
    insurers ||--o{ quote_options : ofrece
    insurers ||--o{ insurer_coverages : define
    coverages ||--o{ insurer_coverages : parametriza
    quote_options ||--o{ quote_option_coverages : detalla
    quote_options ||--o{ payment_options : financia
    quote_options ||--o| policies : se_emite
    policies ||--o{ policy_events : historial
    policies ||--o{ commissions : genera
    policies ||--o{ claims : registra
    users ||--o{ audit_logs : ejecuta
    users ||--o{ consents : acepta
```

### 4.2 Tablas

> **Multi-tenencia (§1b):** toda tabla marcada 🏢 lleva `organization_id → organizations` y política RLS. Las marcadas 🌐 son catálogo compartido entre todos los tenants.

**Organización (tenant)**

| Tabla | Campos clave |
|---|---|
| `organizations` 🌐 | `id`, `name`, `slug` (subdominio), `logo_url`, `brand_primary_color`, `brand_secondary_color`, `plan`, `is_active`, `created_at` |
| `organization_integrations` 🏢 | `id`, `organization_id`, `provider` (`SOFTSEGUROS`…), `enabled`, `credentials` (jsonb cifrado), `config` (jsonb) — ver §5b.3 |

**Identidad y RBAC**

| Tabla | Campos clave |
|---|---|
| `users` 🏢 | `id`, `organization_id` (nulo solo para `PLATFORM_ADMIN`), `email` (unique, citext), `full_name`, `provider` (`microsoft`\|`google`\|`email`), `provider_account_id`, `is_active`, `last_login_at` |
| `roles` 🌐 | `id`, `code` (`PLATFORM_ADMIN`\|`ADMIN`\|`SUPERVISOR`\|`AGENTE`\|`LECTOR`), `name` — catálogo fijo, no por tenant |
| `permissions` 🌐 | `id`, `code` (ej. `quote:create`, `rate:edit`, `commission:read_all`) |
| `role_permissions` 🌐 | `role_id`, `permission_id` (PK compuesta) |
| `user_roles` 🏢 | `user_id`, `role_id` (PK compuesta) |

**Clientes y objetos asegurados** (🏢 todas)

| Tabla | Campos clave |
|---|---|
| `clients` | `id`, `person_type` (`NATURAL`\|`JURIDICA`), `document_type` (`CEDULA`\|`RUC`\|`PASAPORTE`), `document_number` (unique + índice), `first_name`, `last_name`, `business_name`, `email`, `phone`, `source` (FUENTE del Excel), `assigned_agent_id → users`, `is_anonymized`, `anonymized_at`, `marketing_opt_out` (ARCO, §14) |
| `vehicles` | `id`, `client_id`, `plate`, `brand`, `model`, `year`, `body_type`, `color`, `chassis`, `commercial_value_cents`, `extras_value_cents`, `has_tracker` (afecta deducible de robo), `city` |
| `insured_groups` | `id`, `client_id`, `region` (`SIERRA`\|`COSTA`) — grupo de salud |
| `insured_members` | `id`, `group_id`, `relation` (`TITULAR`\|`DEPENDIENTE`), `age`, `gender`, `birth_date` |

**Catálogo de aseguradoras y tasas** (🌐 `insurers`/`coverages` compartidos · 🏢 el resto — tasas y comisiones negociadas, ver pregunta abierta en §1b)

| Tabla | Campos clave |
|---|---|
| `insurers` 🌐 | `id`, `code` (`AIG`,`SESA`,`GENERALI`,`ZURICH`,`SWEADEN`,`ATLANTIDA`,`ALIANZA`,`CONSTITUCION`,`UNIDOS`,`LATINA`,`ASEGSUR`,`CHUBB`,`CONDOR`,`BMI`,`HUMANA`,`SALUDSA`,`CONFIAMED`,`BUPA`…), `name`, `branch` (`AUTOS`\|`SALUD`), `logo_url`, `is_active`, `integration_mode` (`MANUAL`\|`API`) |
| `coverages` 🌐 | `id`, `code` (`RC`,`AP`,`GM`,`AUTO_SUSTITUTO`,`AMPARO_PATRIMONIAL`…), `name`, `branch`, `value_type` (`BOOLEAN`\|`AMOUNT`\|`TEXT`), `display_order` |
| `insurer_coverages` | `insurer_id`, `coverage_id`, `granted` (bool), `amount_cents`, `text_value`, `valid_from`, `valid_to` — **versionado por vigencia, nunca UPDATE destructivo** |
| `rate_tables` | `id`, `organization_id`, `insurer_id`, `branch`, `visibility` (`PRIVATE`\|`TEMPLATE`), `cloned_from_id`, `is_confirmed`, `valid_from`, `valid_to`, `created_by` — ver §1b para el modo plantilla |
| `rate_rules` | `id`, `rate_table_id`, `vehicle_age_min/max`, `value_min_cents`, `value_max_cents`, `body_type`, `usage_type`, `rate_percent` (`numeric(7,5)`), `min_premium_cents`, `emission_fee_cents` |
| `deductible_rules` | `id`, `insurer_id`, `kind` (`PARCIAL`\|`TOTAL_DANO`\|`TOTAL_ROBO`), `percent_of_loss`, `percent_of_insured_value`, `min_amount_cents`, `requires_tracker`, `text_label` |

**Cotización** (🏢 todas)

| Tabla | Campos clave |
|---|---|
| `quotes` | `id`, `code` (correlativo visible, ej. `COT-2026-00184` — real por organización y año desde `quote_code_sequences`, ver nota debajo de esta tabla), `client_id`, `agent_id`, `branch`, `operation_type` (`NUEVA`\|`RENOVACION`), `status` (`BORRADOR`\|`ENVIADA`\|`ACEPTADA`\|`VENCIDA`), `previous_insurer_id`, `previous_policy_number`, `previous_expiry_date`, `valid_until`, `created_at` |
| `quote_code_sequences` | `id`, `organization_id`, `year`, `last_value` — una fila por (organización, año); `last_value` se incrementa con UPSERT atómico, nunca con lectura+escritura separadas |
| `quote_risks` | `id`, `quote_id`, `risk_number` (1–4), `vehicle_id`, `insured_group_id`, `insured_value_cents`, `extras_value_cents` — soporta los "RIESGO 1..4" del Excel |
| `quote_options` | `id`, `quote_risk_id`, `insurer_id`, `modality` (`ANUAL`\|`POR_KM`), `net_premium_cents`, `super_bancos_cents` (3.50%), `campesino_cents` (0.50%), `emission_fee_cents`, `iva_cents` (15%), `total_premium_cents`, `rate_percent_applied`, `source` (`MANUAL`\|`API`), `raw_response` (jsonb, respuesta cruda de API), `quoted_at`, `is_recommended` |
| `quote_option_coverages` | `quote_option_id`, `coverage_id`, `granted`, `amount_cents`, `text_value` — **snapshot inmutable** de lo cotizado |
| `payment_options` | `id`, `quote_option_id`, `method` (`CONTADO`\|`TARJETA`), `installments` (6\|9\|12), `has_interest`, `installment_amount_cents` |

> **Regla clave:** `quote_option_coverages` guarda copia de las condiciones al momento de cotizar. Si la aseguradora cambia su cobertura mañana, la cotización enviada al cliente sigue siendo reproducible tal cual se emitió.

> **`quotes.code` — correlativo real (cierra el TODO(Fase 1) de §12):** `generateQuoteCode()` generaba un sufijo aleatorio a propósito, sin ninguna garantía de unicidad. Ahora `nextQuoteCode()` (`domains/quoting/services/quote-code.service.ts`, compartido entre Autos y Salud — antes cada uno tenía su propia copia del mismo placeholder) hace un UPSERT atómico sobre `quote_code_sequences` (`INSERT ... ON CONFLICT (organization_id, year) DO UPDATE SET last_value = last_value + 1`): dos cotizaciones creadas al mismo tiempo en la misma organización nunca repiten número, sin necesitar un `SELECT ... FOR UPDATE` aparte. **Verificado contra Postgres real:** 3 llamadas secuenciales dan `00001`/`00002`/`00003` sin saltos, y 10 llamadas concurrentes (`Promise.all`) dan 10 códigos únicos y consecutivos.

**Cartera, comisiones y siniestros** (🏢 todas — columnas confirmadas en las hojas `BASE EMISIONES`/`BASE PENDIENTE`/`BASE COMISIONES`/`BASE CANCELADAS`/`BASE SINIESTROS` del Excel; los *valores* de los enums de estado son diseño de Cotizador Delta Seguros, no un vocabulario fijo del Excel — ver nota en `src/db/schema/enums.ts` y EXCEL-AUDIT.md §4)

| Tabla | Campos clave |
|---|---|
| `policies` | `id`, `quote_option_id`, `policy_number`, `insurer_id`, `client_id`, `branch`, `issue_status` (`PENDIENTE`\|`EMITIDA`\|`NO_EMITIDA`), `payment_status` (`PENDIENTE`\|`PAGADO`), `lifecycle_status` (`VIGENTE`\|`CANCELADA`), `inspection_required`, `starts_at`, `ends_at`, `premium_cents`, `invoice_number` (FACTURA), `annex_number` (ANEXO), `cancelled_at`, `cancellation_reason`, `notes` |
| `policy_installments` | `id`, `policy_id`, `installment_number` (1..N), `due_date`, `amount_cents`, `is_paid`, `paid_at` — una fila por cuota en vez de las 12 columnas fijas 1-12 de `BASE PENDIENTE` |
| `policy_events` | `id`, `policy_id`, `event_type`, `from_status`, `to_status`, `notes`, `user_id`, `created_at` — historial append-only |
| `commissions` | `id`, `policy_id`, `insurer_id`, `agent_id`, `base_amount_cents`, `percent`, `amount_cents`, `status` (`PENDIENTE`\|`COMISIONADA`), `paid_at`, `notes` — creada automáticamente al emitir una póliza (confirmado: la macro `ALTA_EN_BASE_PENDIENTE` escribe en `BASE_PENDIENTE` **y** en `BASE_COMISIONES` en el mismo paso) |
| `claims` | `id`, `policy_id` (opcional, ver nota abajo), `branch`, `insurer_id`/`client_name`/`client_document_number`/`policy_number` (solo si no hay `policy_id`), `claim_number`, `status` (`REPORTADO`\|`APROBADO`\|`REPARADO`), `occurred_at`, `reported_at`, `description`, `deductible_applied_cents`, `workshop` (TALLER), `advisor_name` (ASESOR), `contact_phone` (CONTACTO), `has_third_party_liability` (RC — única lista de validación SI/NO real de esa hoja), `third_party_plate` (PLACA RC), `claim_value_cents` (VALOR), `third_party_value_cents` (VALOR RC), `notes` |
| `claim_events` | `id`, `claim_id`, `event_type` (`NOTA`\|`STATUS_CHANGE`), `note`, `from_status`, `to_status`, `user_id`, `created_at` — historial append-only, ver nota abajo |

> **`claim_events` (2026-10-27) — reemplaza el Excel/OneDrive de seguimiento de siniestros.** El usuario reportó que hoy el seguimiento de un siniestro (quién llamó al taller, qué contestó la aseguradora, cuándo se aprobó) se lleva en un Excel compartido por OneDrive: una celda de observaciones que cada quien sobrescribe, sin quién escribió qué ni cuándo. `/siniestros/[claimId]` (nueva página de detalle, antes solo existía la lista) muestra ese historial como una especie de chat — cada nota escrita a mano (`addClaimNote()`) y cada cambio de estado (`updateClaimStatus()`, que ahora además de cambiar `claims.status` inserta un evento `STATUS_CHANGE` con de-dónde/a-dónde) quedan como filas separadas, ordenadas por fecha, con el nombre del usuario y la hora — nunca se sobrescribe lo anterior. Mismo patrón append-only que `policy_events` (§4.2), que existía desde antes pero nunca se mostraba en ninguna pantalla. RLS igual que el resto de tablas 🏢 (`migrations/rls/0024_claim_events.sql`). Verificado en vivo contra Postgres real (no solo tipado): nota agregada, dos cambios de estado consecutivos, los 3 quedan en orden con autor y hora.

> **`claims.policy_id` opcional (2026-10-27) — siniestro sin póliza de Cartera.** El usuario pidió poder reportar un siniestro directo desde Siniestros, sin pasar por una póliza ya cargada. Coincide con el Excel: en `BASE_SINIESTROS`, ASEGURADORA/POLIZA/C.I./NOMBRES/APELLIDOS son columnas de texto libre, no una referencia a otra hoja — siempre se pudo anotar un siniestro sin que la póliza estuviera en ningún otro lado. `/siniestros/nuevo` sin `?policyId=` (botón "+ Reportar siniestro" nuevo en la lista) pide esos datos a mano: ramo, aseguradora (del catálogo `insurers`, para no tener typos), cliente, cédula/RUC y N° de póliza en texto libre, guardados en `claims.insurer_id`/`client_name`/`client_document_number`/`policy_number` — **solo** cuando no hay `policy_id`. `claims.branch` es columna propia (no derivada del join a `policies`) para que la lista filtre por ramo del usuario sin depender de si hay póliza o no. `list()`/`getDetail()` usan `LEFT JOIN` + `coalesce()` para mostrar uno u otro según el caso (alias `standalone_insurer` sobre `insurers` para el segundo FK). El reportado con póliza (desde Cartera) no cambió: sigue trayendo marca/aseguradora/cliente de la póliza, sin pedirlos de nuevo. Verificado en vivo: un siniestro sin póliza (fila "sin póliza" en la lista, link a Cartera ausente) y uno con póliza (como antes) conviven en la misma tabla sin pisarse.

**Cumplimiento y auditoría** (🏢 todas — §8)

| Tabla | Campos clave |
|---|---|
| `consents` | `id`, `user_id`, `client_id`, `policy_version`, `terms_version`, `accepted_at`, `ip_address` (inet), `user_agent` |
| `audit_logs` | `id`, `user_id`, `action`, `entity_type`, `entity_id`, `ip_address` (inet), `user_agent`, `metadata` (jsonb), `created_at` — **append-only, sin UPDATE/DELETE** |
| `arco_requests` | `id`, `client_id`, `type` (`ACCESO`\|`RECTIFICACION`\|`CANCELACION`\|`OPOSICION`), `status` (`RECIBIDA`\|`EN_PROCESO`\|`COMPLETADA`\|`RECHAZADA`), `channel`, `notes`, `requested_by_user_id`, `requested_at`, `resolved_by_user_id`, `resolved_at`, `resolution_notes` — derechos ARCO, §14 |

### 4.3 Índices mínimos

```sql
CREATE INDEX idx_quotes_agent_created   ON quotes (agent_id, created_at DESC);
CREATE INDEX idx_quotes_client          ON quotes (client_id);
CREATE INDEX idx_quote_options_risk     ON quote_options (quote_risk_id, total_premium_cents);
CREATE INDEX idx_policies_renewal       ON policies (ends_at) WHERE lifecycle_status = 'VIGENTE';
CREATE INDEX idx_clients_document       ON clients (document_number);
CREATE INDEX idx_audit_entity           ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_rate_rules_lookup      ON rate_rules (rate_table_id, vehicle_age_min, vehicle_age_max);
```

---

## 5. Puerto de aseguradoras (clave para Fase 4)

```ts
// src/domains/quoting/gateways/insurer.gateway.ts
import type { RiskInput, InsurerQuote } from "../schemas/quote.schema";

export interface InsurerGateway {
  readonly insurerCode: string;
  readonly mode: "MANUAL" | "API";
  quote(risk: RiskInput): Promise<InsurerQuote>;
}
```

```ts
// src/domains/quoting/gateways/manual.adapter.ts — Fase 1
export class ManualRateAdapter implements InsurerGateway {
  readonly mode = "MANUAL" as const;
  constructor(
    readonly insurerCode: string,
    private readonly rates: RateRepository,
    private readonly calculator: PremiumCalculator,
  ) {}

  async quote(risk: RiskInput): Promise<InsurerQuote> {
    const rule = await this.rates.findApplicableRule(this.insurerCode, risk);
    if (!rule) return { insurerCode: this.insurerCode, status: "NO_COTIZA" };
    return this.calculator.build(this.insurerCode, risk, rule);
  }
}
```

En Fase 4 se agrega `AigApiAdapter implements InsurerGateway` y se registra en el resolver. `quote.service.ts` no se modifica: sigue haciendo `Promise.allSettled` sobre los gateways activos. Una aseguradora caída no rompe la comparación — devuelve `NO_COTIZA` y las demás siguen.

---

## 5b. Integración con SoftSeguros (sistema de gestión interno de Delta)

Delta ya opera **SoftSeguros** (`app.softseguros.com`) para pólizas, pagos, renovaciones y notificaciones. Revisé su documentación pública (`/docs/auth`, `/docs/poliza`, `/docs/cliente`) — es una API REST real, no un sistema cerrado, y esto **cambia una decisión de diseño de Fase 3** que conviene resolver ahora aunque la integración se construya después.

### 5b.1 Qué expone la API

| Recurso | Endpoints relevantes | Contenido |
|---|---|---|
| Auth | `POST /api-token-auth/` | Basic Auth o Token (`Authorization: Token …`), sin OAuth2/JWT |
| Clientes | `POST/GET /api/cliente/`, `GET /api/cliente/listar_cliente_por_documento/` | Persona natural o jurídica. `tipo_documento` incluye `ruc`, `cedula`, `pasaporte` — compatible con Ecuador |
| Pólizas | `POST/PUT/GET /api/poliza/`, `GET /api/estadopoliza/` | Alta y estado de póliza, prima, IVA, comisión, vigencia |
| Pagos | `POST /api/poliza/{id}/crear_pagos_multiples/`, `POST /api/pagopoliza/{id}/comisionar/` | Cronograma de pagos y comisión por pago |
| Siniestros | `POST/GET /api/siniestro/`, `/api/amparoafectado/` | Alta y seguimiento de siniestro |
| Aseguradoras / ramos | `/api/aseguradora/`, `/api/ramomarca/`, `/api/ramo/` | Catálogo propio de aseguradoras y líneas de negocio |

⚠️ **Ojo con los impuestos:** el ejemplo de su propia documentación trae `porcentaje_iva_prima: 19.0` — es el IVA de Colombia (SoftSeguros es una plataforma regional). **Nunca debe calcular impuestos por nosotros** — Cotizador Delta Seguros calcula IVA 15% / SB 3.5% / SC 0.5% de Ecuador (§6) y solo *envía* el resultado ya calculado a los campos `prima`, `iva`, `total` de SoftSeguros.

### 5b.2 La decisión de diseño

SoftSeguros ya hace, en producción, buena parte de lo que había diseñado para la **Fase 3** desde cero: seguimiento de pólizas emitidas, pagos, comisiones y siniestros. Construir eso otra vez en Cotizador Delta Seguros sería trabajo duplicado y, peor, dos sistemas de verdad divergentes (¿cuál manda si Cotizador Delta Seguros y SoftSeguros no coinciden?).

**Mi recomendación:** Cotizador Delta Seguros es la fuente de verdad **solo del proceso de cotización** (todo lo que pasa antes de que exista una póliza: `quotes`, `quote_risks`, `quote_options`). En el momento en que el cliente acepta una oferta y se emite, Cotizador Delta Seguros **empuja** esa póliza a SoftSeguros (`POST /api/poliza/` + `crear_pagos_multiples`) vía el mismo patrón de puerto/adaptador que `InsurerGateway`:

```ts
// src/domains/policies/gateways/policy-management.gateway.ts
export interface PolicyManagementGateway {
  createPolicy(input: NewPolicyInput): Promise<{ externalId: string }>;
  createPaymentSchedule(externalId: string, plan: PaymentPlan): Promise<void>;
  getPolicyStatus(externalId: string): Promise<PolicyStatus>;
}
// Fase de integración: SoftSegurosAdapter implements PolicyManagementGateway
```

Con esto, **Fase 3 deja de ser "construir back-office desde cero"** y pasa a ser mucho más liviana: las tablas `policies`/`commissions`/`claims` de `ARCHITECTURE.md` §4.2 quedan como **cache local de solo lectura** (para que los dashboards de Cotizador Delta Seguros no dependan de la latencia/disponibilidad de SoftSeguros), sincronizada desde SoftSeguros — no como el sistema donde se gestionan directamente. Eso reduce trabajo (no hay que construir seguimiento de pagos/notificaciones/renovaciones desde cero, ya existe) y evita el problema de "dos verdades".

**Necesito que confirmes:** ¿estás de acuerdo con que SoftSeguros sea el sistema de registro para pólizas/pagos/comisiones/siniestros una vez emitidos, y Cotizador Delta Seguros se enfoque en cotizar + comparar + empujar la emisión? Si en cambio quieres que Cotizador Delta Seguros lleve su propio control independiente (por ejemplo, porque van a dejar SoftSeguros a futuro), el diseño de §4.2 se queda como está y la integración es una sincronización de dos vías, no una de una sola. Cambia cómo diseño Fase 3.

### 5b.3 Que quede opcional para futuros tenants — así se resuelve

Confirmaste que Cotizador Delta Seguros se integra con SoftSeguros **para el trabajo de Delta**, pero que un broker futuro que la arriende no debe tener eso como requisito ni bloqueo. El patrón de puerto/adaptador de §5b.2 ya resuelve esto de forma natural — solo falta que la *decisión de qué adaptador usar* se resuelva por tenant, no de forma global:

```
organization_integrations
  id
  organization_id      → FK a organizations
  provider              'SOFTSEGUROS' | (futuro: otro sistema de gestión)
  enabled                boolean
  credentials            jsonb, cifrado a nivel de columna (nunca texto plano)
  config                 jsonb — mapeos específicos del tenant (ids de ramo, sede, vendedor en SoftSeguros)
```

En tiempo de ejecución, el resolver de `PolicyManagementGateway` busca si la organización tiene una fila `enabled=true` en `organization_integrations`. Si la tiene, usa `SoftSegurosAdapter`. **Si no la tiene —porque es un broker nuevo que todavía no usa SoftSeguros, o simplemente no quiere—, usa un `NullPolicyGateway`**: la emisión se guarda en Cotizador Delta Seguros normalmente y no se empuja a ningún lado. Nada del flujo de cotización, comparación o generación de carátula depende de si esta integración existe. Eso es exactamente "que no sea impedimento tenerlo deshabilitado": es un `if` en un resolver, no una ramificación del producto.

### 5b.4 Histórico — se trae de SoftSeguros, no del Excel

Se descarta migrar el Excel (confirmado — `BASE VEHICULOS`, `EMISIONES`, `PENDIENTE`, `COMISIONES`, `CANCELADAS`, `SINIESTROS` están vacías de todos modos, ver `EXCEL-AUDIT.md`). El histórico real de Delta — pólizas activas, no renovadas, canceladas y creadas por error — vive en SoftSeguros, y ya lo cubre el mismo puerto: se le agrega el lado de **lectura**.

```ts
export interface PolicyManagementGateway {
  createPolicy(input: NewPolicyInput): Promise<{ externalId: string }>;
  createPaymentSchedule(externalId: string, plan: PaymentPlan): Promise<void>;
  getPolicyStatus(externalId: string): Promise<PolicyStatus>;
  listPolicies(filter: { since?: Date; page: number }): Promise<PagedResult<ExternalPolicy>>; // ← backfill histórico
}
```

`SoftSegurosAdapter.listPolicies` pagina `GET /api/poliza/` (su propia documentación dice máximo 10 registros por página) y cruza cada póliza contra `GET /api/estadopoliza/` para mapear su estado real. Esto reemplaza por completo la Fase 6 que había planteado como "migración de Excel con validación punto a punto" — ya no aplica, era la solución al problema equivocado.

**Lo que sigue pendiente para poder construir esto** (no para diseñarlo, ya está diseñado): credenciales de API de SoftSeguros, y el resultado real de `GET /api/estadopoliza/` en la cuenta de Delta — ahí van a aparecer los nombres exactos que usan para "vigente", "no renovada", "cancelada" y "creada por error" (es un catálogo propio de cada cuenta, no un enum fijo de SoftSeguros), y con eso mapeo cada uno a `policies.lifecycle_status`/`issue_status` sin adivinar. Las pólizas "creadas por error" probablemente se importan pero se excluyen de los dashboards por defecto — lo dejo como bandera (`is_void` o similar) en vez de borrarlas, para no perder el registro.

---

## 6. Código base — vista principal (comparador)

**Cálculo de prima** (impuestos ecuatorianos, tomados del Excel):

```ts
// src/domains/quoting/services/premium.calculator.ts
const SUPER_BANCOS = 0.035;  // 3.50%
const SEGURO_CAMPESINO = 0.005; // 0.50%
const IVA = 0.15;            // 15%

export function buildPremium(netCents: bigint, emissionFeeCents: bigint) {
  const superBancos = mulRate(netCents, SUPER_BANCOS);
  const campesino   = mulRate(netCents, SEGURO_CAMPESINO);
  const taxableBase = netCents + superBancos + campesino + emissionFeeCents;
  const iva         = mulRate(taxableBase, IVA);
  return {
    netCents,
    superBancosCents: superBancos,
    campesinoCents: campesino,
    emissionFeeCents,
    ivaCents: iva,
    totalCents: taxableBase + iva,
  };
}
```

**Página del comparador** (Server Component, sin lógica de negocio):

```tsx
// src/app/(dashboard)/cotizar/autos/[quoteId]/comparar/page.tsx
import { notFound } from "next/navigation";
import { requirePermission } from "@/domains/identity/services/rbac.service";
import { comparisonService } from "@/domains/quoting/services/comparison.service";
import { ComparisonTable } from "@/components/quoting/ComparisonTable";

export default async function CompararPage({
  params,
}: { params: Promise<{ quoteId: string }> }) {
  const { quoteId } = await params;
  const session = await requirePermission("quote:read");

  const comparison = await comparisonService.getForQuote(quoteId, session.user.id);
  if (!comparison) notFound();

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">
          Comparativa — {comparison.clientName}
        </h1>
        <p className="text-sm text-muted-foreground">
          {comparison.vehicleLabel} · {comparison.options.length} aseguradoras cotizadas
        </p>
      </header>
      <ComparisonTable comparison={comparison} />
    </section>
  );
}
```

**Server Action** (validar → servicio → revalidar → auditar):

```ts
// src/actions/quote.actions.ts
"use server";
import { revalidatePath } from "next/cache";
import { quoteInputSchema } from "@/domains/quoting/schemas/quote.schema";
import { quoteService } from "@/domains/quoting/services/quote.service";
import { requirePermission } from "@/domains/identity/services/rbac.service";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/domains/shared/audit";

export async function createQuote(formData: FormData) {
  const session = await requirePermission("quote:create");
  await rateLimit(`quote:${session.user.id}`, { limit: 30, window: "1m" });

  const parsed = quoteInputSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, errors: parsed.error.flatten() };

  const quote = await quoteService.create(parsed.data, session.user.id);
  await audit("quote.created", { entityId: quote.id, userId: session.user.id });

  revalidatePath("/cotizar/autos");
  return { ok: true, quoteId: quote.id };
}
```

---

## 7. Identidad visual

Colores extraídos del sitio real (`deltaseguros.com.ec`), ya aplicados en el MVP visual — **re-verificados en vivo** (no de memoria) contra `deltaseguros.com.ec` navegando el sitio y leyendo `getComputedStyle()` de sus propios elementos (botón "COTIZAR"/"COTIZA AHORA", header, texto): los 4 valores son un match exacto, pixel a pixel, sin necesidad de ajustar nada:

```css
--delta-navy: #152a52;   /* institucional — header, fondo del botón "COTIZAR" del sitio real */
--delta-navy-2: #1b325f;
--delta-blue: #01579e;   /* acento / CTA — botón "COTIZA AHORA" del sitio real */
--delta-gray: #797c7f;   /* color de texto secundario del sitio real */
```

Logo: `Delta_Logocolor.png` (fondo claro) / `Delta_Logoblanco.png` (fondo oscuro) — nombres de archivo confirmados contra los `<img src>` reales del sitio (`Delta_Logocolor.png` / `Delta_Logoblanco_blanco.png`).

**Modo oscuro/claro** — ver §20 para el toggle; los tokens de fondo/texto/superficie de cada modo (`--background`, `--foreground`, `--surface`, `--border`, `--muted`) son diseño propio de Cotizador Delta Seguros, no extraídos de ningún lado: el sitio de marketing de Delta Seguros es solo claro, sin variante oscura que copiar.

---

## 8. Seguridad

### 8.1 Frontend
- **HTTPS + TLS 1.3** — forzado en el proveedor (Vercel lo entrega por defecto); HSTS `max-age=63072000; includeSubDomains; preload`.
- **CSP estricta** por middleware, con nonce por request:
  ```
  default-src 'self'; script-src 'self' 'nonce-{N}' https://www.google.com/recaptcha/;
  style-src 'self' 'nonce-{N}'; img-src 'self' data: https:; frame-ancestors 'none';
  object-src 'none'; base-uri 'self'
  ```
- Headers: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` restrictiva.
- **reCAPTCHA v3** en login por email y en el formulario de cotización; se valida el score **en el servidor** (umbral 0.5), nunca en cliente.
- **Ofuscación:** minificación + `productionBrowserSourceMaps: false`.
  > ⚠️ La ofuscación de JS no es un control de seguridad real — cualquier lógica sensible debe vivir en el servidor. Se incluye porque lo pediste, pero no sustituye a §8.2.

### 8.2 Backend / APIs
- **OAuth2/OIDC** vía Microsoft Entra ID y Google. Sesión en cookie `httpOnly`, `Secure`, `SameSite=Lax`, rotación en cada login. JWT solo para el canal servidor↔servidor de Fase 4 (credenciales de aseguradoras en un secret manager, nunca en la BD).
- **Rate limiting** (Redis, sliding window): login 5/min/IP · cotización 30/min/usuario · APIs de aseguradoras según el cupo de cada una.
- **Validación en servidor:** todo input pasa por Zod dentro de la Server Action **antes** de tocar el dominio. Drizzle usa consultas parametrizadas (sin SQL string). Sanitización de cualquier HTML con `isomorphic-dompurify`.
- Autorización por permiso en **cada** Server Action (`requirePermission`), nunca solo ocultando el botón en la UI.

### 8.3 Base de datos
- **Cifrado en reposo:** AES-256 a nivel de volumen (gestionado por el proveedor) + `pgcrypto` a nivel de columna para `document_number` y datos de contacto.
- **Enmascaramiento:** vistas `*_masked` (ej. cédula → `17****4001`) usadas por el rol `LECTOR`; el dato completo solo se expone con permiso `client:read_pii`.
- **Menor privilegio:** rol `app_rw` (CRUD, sin DDL) para la app · `app_ro` para reportes · `app_migrate` (DDL) solo en CI de migraciones. Ningún servicio usa el superusuario.
- **Nunca almacenar:** tarjetas de crédito ni contraseñas en texto plano. La forma de pago se guarda como *plan* (`CONTADO`/`TARJETA` + cuotas), **jamás el número de tarjeta**.

**⚠️ Hueco identificado, sin cerrar:** RLS con `FORCE` en `users` bloquea, por diseño, resolver "a qué `organization_id` pertenece este email" en el momento del login — todavía no hay tenant fijado para que la política deje pasar la fila. Hoy no se manifiesta porque el pool de conexión local corre como superusuario de Postgres (salta RLS por completo, verificado). En cuanto exista el rol `app_rw` de arriba, ese lookup se rompe tal como está. Solución pendiente de implementar: un rol de BD aparte y estrecho (`app_auth`, sin `FORCE RLS` o con una política de excepción explícita) usado *solo* por el callback de login de Auth.js para ese único lookup — nunca por el resto del código. No se construye todavía; queda documentado para no descubrirlo en producción.

### 8.4 Roles (RBAC)

| Rol | Alcance |
|---|---|
| `PLATFORM_ADMIN` | Cross-tenant (§1b) — tu equipo, no un usuario de ningún broker. Crea organizaciones, administra el catálogo compartido |
| `ADMIN` | Todo dentro de **su** organización: ABM de usuarios, tasas y aseguradoras propias |
| `SUPERVISOR` | Ve la cartera y comisiones de todos los agentes de su organización; no edita tasas |
| `AGENTE` | Cotiza, gestiona **sus** clientes y **sus** comisiones, dentro de su organización |
| `LECTOR` | Solo lectura, con PII enmascarada |

Los permisos se resuelven en BD (`role_permissions`), no hardcodeados: agregar un rol es un INSERT, no un deploy. La verificación de permiso (`requirePermission`) siempre valida rol **y** `organization_id` juntos — un `ADMIN` de un broker no puede actuar sobre datos de otro aunque adivine un ID.

---

## 9. Cumplimiento legal (Ecuador — LOPDP)

- **Consentimiento explícito:** checkbox **no premarcado** de Políticas de Privacidad y Términos de Uso. El botón **Cotizar** permanece deshabilitado hasta marcarlo. Se registra en `consents` con versión del documento, timestamp, IP y user-agent.
- **Trazabilidad:** cada acción crítica (cotizar, emitir, cancelar, exportar, ver PII) va a `audit_logs` con usuario, IP, hora, entidad y resultado. Tabla **append-only**: `REVOKE UPDATE, DELETE ON audit_logs FROM app_rw`.
- **Minimización:** solo se recolecta lo que la cotización requiere. Retención definida por política del broker (pendiente de confirmar con Delta — ver §11).
- **Derechos ARCO:** ✅ implementado — ver §14.

---

## 10. Fases

| Fase | Alcance | Estado |
|---|---|---|
| 0 | MVP visual | ✅ Entregado |
| 1 | Auth + RBAC + clientes/vehículos + comparador Autos (13 aseguradoras) + modalidad Auto x Km + carátula PDF | ✅ Completa — login con Microsoft construido (§19), falta que Delta genere las credenciales reales de Entra ID (§11.3); Google sigue sin construir |
| 2 | Módulo Salud (8 aseguradoras, titular + dependientes) | ✅ Completa — BMI, Humana, Confiamed, SaludSA, Pro, VB y Salud genérica con tarifa real (7/8); solo Bupa 100% manual, sin tabla en el Excel (§2.3 de `EXCEL-AUDIT.md`) |
| 3 | Cartera, comisiones, siniestros, KPIs, ARCO | ✅ Completa — cartera/comisiones/siniestros (emitir póliza desde una cotización cotizada, cuotas, comisión automática al emitir), dashboard de KPIs (§14) y derechos ARCO (§14) |
| 4 | Adaptadores API por aseguradora + integración SoftSeguros (push de emisión + backfill de histórico, §5b) | Pendiente |
| 5 | Despliegue, capacitación, entrega | Pendiente |

Presupuesto vigente en `README.md`.

---

## 11. Decisiones — resueltas y abiertas

Auditoría completa hecha sobre el archivo: las 198 macros VBA (`oletools`/`olevba`, cuerpo completo) y las fórmulas de las 30 hojas. Detalle exhaustivo, clasificación de macros y tablas de tarifas exportadas en **[`EXCEL-AUDIT.md`](./EXCEL-AUDIT.md)**. Resumen de lo accionable:

### 11.1 Tasas — ✅ resuelto, con matiz importante

**No están en las macros.** Las 198 subrutinas VBA son navegación (`HOME`, `DASHBOARD`), mostrar/ocultar variantes de plan (`BMI_MOSTRAR_OCULTAR_...`), alta en bases (`ALTA_EN_BASE_EMISIONES`) e impresión (`IMPRIMIR_OFERTA_VH`). **Ninguna calcula prima ni tasa.** El cálculo vive en fórmulas de hoja:

- **AIG, SESA, Generali, Zurich, Sweaden, Atlántida, Alianza, Constitución, Unidos, Asegsur, Chubb (11 de 13):** la celda de Prima Neta (`DATOS OFERTA!C31`, `D31`…) es un **valor literal `0`** — un input que el ejecutivo digita a mano por cotización. No hay tabla de tasas para estas 11 en el archivo.
- **Latina y Cóndor (2 de 13):** **sí tienen un motor de tasas real**, con fórmula `VLOOKUP` contra una tabla en `INFO GENERAL!AF7:AI25` — tasa por rango de valor asegurado × clase de vehículo (`LIVIANO`/`PICKUP`) × antigüedad (≤10 años tabla completa, 11–13 años tasa plana 3%, >13 "NO COTIZA"). Extraje esa tabla completa; la voy a sembrar directo en `rate_rules` en Fase 1 — son datos reales, no de ejemplo.

**Lo que necesito de ti:** para que Fase 1 cotice con cifras reales en las otras 11 aseguradoras, o me pasas la tabla de tasas de cada una (si existe en papel o en otro archivo), o el sistema arranca con esas 11 en modo "digitación manual por cotización" — exactamente como funciona hoy el Excel, solo que centralizado. No es un bloqueante: es la misma limitación que ya tienen, no una nueva.

**Auto x Km — verificado, mismo patrón.** `OFERTA KM!H37` deriva la prima neta a partir de `DATOS OFERTA X KM!E10`, que es un input manual (`0` literal) por cada uno de los 6 rangos de km. No hay tabla de tasas para esta modalidad tampoco. Consecuencia práctica: no hay que construir un motor de cálculo nuevo, solo una variante de formulario con 6 campos de precio (por rango de km) en vez de 1 campo anual — la estimación de +18h en §11.7 ya asumía esto y no cambia.

### 11.2 Comisiones — ✅ resuelto: sí, manual hasta Fase 4

En `BASE COMISIONES!O15` la columna es literalmente **"% COMISION"** como campo de texto/número que se llena a mano por póliza — no hay fórmula ni tabla por aseguradora en ningún lado del archivo. Confirmado: se guarda como **campo editable en `commissions.percent`**, sin valor por defecto, tal como ya trabajan hoy. Cuando se conecte una API de aseguradora en Fase 4, si esa API devuelve el % de comisión se autocompleta; si no, se sigue digitando a mano. Cero trabajo extra por esto.

### 11.3 Microsoft Entra ID — ✅ buenas noticias

Tener cuentas de **Exchange significa que ya tienen Microsoft 365**, y **todo tenant de M365 trae un tenant de Entra ID (Azure AD) incluido automáticamente** — no hay que comprar nada nuevo. Para confirmarlo y avanzar:

1. Alguien con rol de **Administrador global** o **Administrador de aplicaciones** entra a [entra.microsoft.com](https://entra.microsoft.com) con su cuenta corporativa.
2. Si entra, el tenant ya existe (va a ser el caso).
3. `Aplicaciones → Registros de aplicaciones → Nuevo registro`, agrega el redirect URI `https://<dominio-de-producción>/api/auth/callback/microsoft-entra-id`.
4. Me pasa `Tenant ID`, `Client ID` y genera un `Client Secret` — eso es todo lo que necesito para el login con Microsoft.

Si nadie en Delta tiene ese rol de administrador hoy, es cuestión de pedírselo a quien gestiona la suscripción de M365 (probablemente el mismo proveedor de correo/soporte IT).

El botón "Iniciar sesión con Microsoft" y el filtro de dominio ya están construidos del lado de Cotizador Delta Seguros — ver §19. Lo único que falta para que funcione de verdad son esas 3 credenciales.

### 11.4 Auto x Km — ✅ resuelto: entra en Fase 1

Confirmado también en las macros: `AUTOXKM()`, `DATOS_CLIENTE_XKM()`, `ALTA_EN_BASE_VEHICULOS_XKM()`, `ACTUALIZAR_BASE_VEHICULOS_XKM()`, `OFERTA_XKM()`, `IMPRIMIR_OFERTA_XKM()` — es un flujo paralelo completo al de Autos anual, con sus propias hojas (`DATOS OFERTA X KM`, `OFERTA KM`). Reutiliza la mayor parte del dominio (`quote_risks`, `quote_options`, catálogo de coberturas), así que el costo incremental es menor que construirlo desde cero, pero **no es gratis**: sube el presupuesto de Fase 1 en ~18h. Ya está reflejado en la tabla de §11.7 y en `README.md`.

**Hallazgo posterior — alcance real vs. construido:** verificación celda por celda de `DATOS OFERTA X KM` y `OFERTA KM` (las 15/45 columnas completas de ambas hojas) confirma que el producto real de Delta es **exclusivo de AIG** — ninguna de las otras 12 aseguradoras de Autos tiene esa hoja poblada, y `MENU!H99` trae un solo botón `AUTOXKM` (no uno por aseguradora, a diferencia de los toggles `_MOSTRAR_OCULTAR` que sí existen por aseguradora en el flujo anual). Lo ya construido (`comparisonService.runKmComparisonForRisk`) genera igual una fila por cada una de las 13 aseguradoras × 6 rangos de km — 78 celdas de digitación manual por riesgo en vez de 6. Se lo planteé explícitamente al usuario (dueño del producto) y **decidió mantener las 13 aseguradoras como están** — decisión de producto, no un dato que faltaba verificar. Queda documentado acá por si en algún momento se revisita.

### 11.4b Salud (AM) — hallazgo mayor: sí hay motor de tarifas real

A diferencia de Autos, la línea Salud **no depende de digitación manual**. Existe una hoja oculta (`BASES ASEGURADORAS AM`, 238×152 celdas) con tablas de tarifa reales por edad × región × plan × deducible para Humana, BMI, SaludSA, Pro, Confiamed, VB y Salud genérica — las 7 ya sembradas con datos reales, rango de cada una confirmado por su propia fórmula VLOOKUP, no por posición/rótulo cercano (solo Bupa no tiene tabla, ver `EXCEL-AUDIT.md` §2.3). Está exportada completa en [`reference-data/salud_bases_aseguradoras_am_RAW.csv`](./reference-data/salud_bases_aseguradoras_am_RAW.csv). Cambia el diseño de `rate_rules` para Fase 2: no es "tramo × tasa fija" como en Autos, es una tabla multidimensional. Detalle completo en `EXCEL-AUDIT.md` §2.3.

### 11.4c SoftSeguros — parcialmente resuelto

✅ Confirmado: se integra para Delta, y **debe ser opcional/deshabilitable para futuros tenants sin bloquear el producto** — resuelto con el patrón `organization_integrations` + `NullPolicyGateway` en §5b.3, ya reflejado en el esquema de §4.2.

Sigue abierto: si SoftSeguros queda como sistema de registro de pólizas/pagos/comisiones/siniestros (mi recomendación, §5b.2) o si Cotizador Delta Seguros lleva su propio control en paralelo. Y, cuando toque construirla: credenciales de API y si el plan de SoftSeguros que tiene Delta habilita acceso a la API (no todos los planes SaaS lo hacen).

### 11.4d Multi-tenencia — resuelto

Ver §1b. Ambas preguntas cerradas:
1. ✅ **Sí, las tasas/comisiones de Delta sirven de plantilla.** `rate_tables` tiene modo `TEMPLATE`: un tenant nuevo clona la plantilla a su propia tabla (`cloned_from_id`) y queda `is_confirmed = false` hasta que la revisa — nunca cotiza en producción con la tasa negociada de otro broker sin confirmarla primero como propia. RLS lo permite en lectura, nunca en escritura.
2. ✅ El campo de marca (`organizations.brand_primary_color`, `brand_secondary_color`, `logo_url`) queda en el esquema desde ya. **El motor de theming (aplicarlo de verdad en la UI y en la carátula PDF) no se construye todavía** — se activa cuando exista un segundo tenant real, no antes.

### 11.5 Retención de datos — abierto

Sigue pendiente: ¿cuántos años deben conservarse cotizaciones y pólizas según la política interna del broker (o la normativa de seguros de la Superintendencia)? Afecta si `audit_logs` y `policies` llevan borrado/archivado automático.

### 11.6 Migración histórica — ✅ resuelto: no se migra el Excel, se importa desde SoftSeguros

Confirmado con el contenido real (no solo el conteo de filas) de las 7 hojas `BASE *`: seis están completamente vacías (solo encabezados) y `BASE AM` tiene apenas 6 registros reales de salud (sep/2024–may/2025). El histórico real y completo de la empresa —pólizas activas, no renovadas, canceladas y creadas por error— vive en SoftSeguros, no en este archivo.

**Decisión:** se descarta migrar el Excel. El histórico se trae con `PolicyManagementGateway.listPolicies()` contra la API de SoftSeguros — mismo puerto que la integración de emisión, ver §5b.4. Deja de existir como "Fase 6" separada; es parte de la Fase 4.

### 11.7 Presupuesto actualizado

Con Auto x Km sumado a Fase 1 (el resto de fases no cambia):

| Fase | Horas | Precio |
|---|---|---|
| 1 — Plataforma base, Autos + Auto x Km | 94h | $1.128 |
| 2 — Salud | 30h | $365 |
| 3 — Back-office | 34h | $408 |
| 4 — API piloto (3 aseg.) + SoftSeguros (emisión + histórico, §5b) | 48h + *por definir* | $576 + *por definir* |
| 5 — Despliegue | 5h | $60 |

- **Base (1+3+5): $1.596**
- **Recomendado (1+2+3+5): $1.961**
- **Completo con piloto API (1–5): $2.537**

⚠️ No incluye todavía las horas de multi-tenencia (§1b) ni de la integración SoftSeguros (§5b) — se suman cuando se recalcule, ver nota en `README.md`.

---

## 12. Convenciones operativas

- **Commits:** Conventional Commits (`feat:`, `fix:`, `chore:`). Rama por fase: `fase-1-autos`.
- **Migraciones:** `drizzle-kit generate` → revisar SQL a mano → commit. Nunca `push` directo a producción.
- **Sin datos reales de clientes en desarrollo.** Seeds sintéticos en `src/db/seed.ts`.
- **Definition of done por fase:** tests de dominio en verde · flujo E2E principal en verde · migración aplicada · `ARCHITECTURE.md` actualizado.

---

## 13. Autocompletar desde fuentes externas (cédula, placa, avalúo)

Como en otros cotizadores en línea de Ecuador, se investigó autocompletar datos desde el documento del cliente y desde la placa del vehículo, para reducir digitación. Antes de construir nada se investigó qué fuentes son realmente públicas y sin autenticación — no se construyó sobre un endpoint no documentado o protegido sin autorización explícita.

| Dato | Fuente investigada | Resultado |
|---|---|---|
| Nombre desde cédula | SRI — `srienlinea.sri.gob.ec/sri-catastro-sujeto-servicio-internet/rest/ConsolidadoContribuyente/obtenerPorNumerosRuc` | ✅ **Implementado.** Pública, sin autenticación, confirmada en vivo (probada primero contra el RUC institucional del propio SRI antes de tocar cualquier dato personal). El RUC de persona natural es cédula + `"001"` — convención del propio SRI, no un truco. `razonSocial` de persona natural es el nombre legal completo, misma fuente que usaría el Registro Civil (que no tiene servicio público propio). |
| Datos del vehículo desde placa | ANT — portal de consulta vehicular | ❌ No implementado. Sin API pública documentada; el propio portal aclara que el nombre del propietario está protegido por LOPDP y no se muestra en la consulta pública. Construir esto requeriría scraping de un portal interactivo (con posible CAPTCHA) sin autorización — fuera de lo que se hace en este proyecto. |
| Avalúo comercial desde marca/modelo/año o placa | PatioTuerca (guía de precios), SRI avalúo vehicular | ❌ No implementado. PatioTuerca solo tiene un formulario web, sin API pública. El avalúo vehicular del SRI existe pero vive bajo `sri-en-linea` (requiere sesión del contribuyente autenticado), no es un endpoint público como el de RUC. |

**Diseño — puerto/adaptador, mismo patrón que `InsurerGateway` (§5):**

```
domains/lookup/
  gateways/
    cedula-lookup.gateway.ts        # interfaz — PersonLookupResult: FOUND | NOT_FOUND | ERROR
    sri-cedula-lookup.adapter.ts    # implementación real contra el SRI
  cedula.validator.ts               # módulo 10 — valida antes de gastar una llamada externa
  razon-social.parser.ts            # "APELLIDO1 APELLIDO2 NOMBRE1.." → {firstName, lastName}
```

`lookupPersonByCedula()` (`src/actions/lookup.actions.ts`) exige `client:read_pii` (es una consulta de identidad de un tercero) y se audita como `cedula.lookup` — mismo criterio que ver la cédula/nombre de un cliente (§9). Nunca bloquea el formulario: `NOT_FOUND` o `ERROR` (timeout, SRI caído) dejan los campos para digitación manual, igual que cualquier otro dato sin fuente real en este proyecto — nunca se inventa un nombre.

Botón "Buscar en SRI" junto al campo Documento en ambos formularios de nueva cotización (Autos y Salud) — ver `src/components/shared/CedulaLookupButton.tsx`.

> **Corrección (§20.1):** todas las notas de este documento que dicen "no se pudo confirmar por el problema de hidratación, atribuido a la herramienta de automatización" estaban mal diagnosticadas. La causa real era la CSP de `proxy.ts`, presente desde el primer commit del proyecto — bloqueaba en silencio los scripts inline que el propio Next.js necesita para hidratar, en **cualquier** navegador, no solo en la herramienta de automatización. Se corrigió (nonce por request) el 2026-09-13, encontrado por el usuario probando la demo en su Chrome real. Ver §20.1 para el detalle completo y qué se volvió a verificar después del fix.

**Nota de verificación (antes del fix de §20.1):** el pipeline completo (validación local, llamada real al SRI, parseo de nombre, permiso + auditoría contra la BD) se verificó con scripts directos y tests unitarios (`cedula.validator.test.ts`, `razon-social.parser.test.ts`). La interacción del botón en el navegador (clic → Server Action) no se pudo confirmar en esta sesión: el entorno de automoción del navegador usado para probar tuvo un problema de hidratación de React ajeno a este código (confirmado con `curl` que el HTML del servidor sí trae el script de arranque correcto de Next.js) que dejó inertes todos los botones `onClick` de la página, no solo este — mismo patrón, ya documentado antes en este proyecto, de que la automatización del navegador puede fallar sin que sea un bug de la app.

### 13.1 Investigación adicional — competencia y PatioTuerca

A pedido del usuario se investigaron en vivo (navegador real, no solo búsqueda web) 5 cotizadores de seguro de auto que operan en Ecuador — Zurich, AseguraDeUna, Sur One, Prodeseg y Seguros.com — para confirmar si alguno resuelve el autocompletado de datos del vehículo o el avalúo desde la placa. **Ninguno lo hace** — los 5 piden marca/modelo/año/placa/valor comercial como texto libre o selects estáticos, igual que Cotizador Delta Seguros. Zurich (aseguradora grande, con presupuesto) tiene exactamente los mismos campos que ya construimos.

Al inspeccionar Prodeseg con las herramientas de red del navegador (no ingeniería inversa de nada oculto — son las mismas llamadas que dispara su propia página al cargar, sin autenticación) se confirmó que:
- Su catálogo de marcas (`/api/public/marcas`) es real, público, y sirvió de referencia para curar `vehicle_brands` (§15).
- **Prodeseg es quien opera el cotizador de seguros embebido en PatioTuerca** — su propio JSON de aseguradoras trae `landingsEnabled: ["PRODESEG","PATIOTUERCA"]`. Mismo backend, dos marcas al frente.
- Un intento de enviar el formulario (con autorización explícita del usuario, usando su propio correo) reveló que la validación de email de Prodeseg (`zero-bounce`, un servicio de terceros) está bloqueada por Cloudflare (`error code: 1020`) — no se intentó sortear ese bloqueo, es exactamente el tipo de protección que este proyecto no evade.

**PatioTuerca — corrección: sí hay un precio real, en una página distinta a la que se probó primero.** El widget interactivo "Nuevo avalúo" (el que pide tipo/marca/modelo/año en un solo formulario) se probó dos veces, en dos páginas distintas, y las dos veces mostró *"Este contenido no está disponible en este momento"* — eso sigue roto, confirmado dos veces. Pero es una feature *distinta* de la guía de precios estática: en `ecuador.patiotuerca.com/precio/autos/{marca}/{modelo}/{año}` (con año incluido en la URL) sí aparece un precio real — "Precio ideal / más bajo / más alto", calculado sobre datos de sus propias publicaciones, no un solo anuncio. Ver §16 para el detalle y por qué igual no se integra por API.

---

## 14. KPIs y derechos ARCO (cierre de Fase 3)

### 14.1 KPIs — dashboard

El Excel original **no tiene un tablero real que reproducir**: las hojas `DASHBOARD` y `BASE DASHBOARD` están completamente vacías (confirmado al auditar Fase 3, sin una sola celda con contenido, ni fórmula `COUNTIF`/`SUMIF` que sugiera qué métrica mostrar). Las métricas de `/dashboard` son diseño propio de Cotizador Delta Seguros sobre los datos que el dominio ya genera, no algo extraído del archivo original:

- Cotizaciones (total, por estado, por ramo).
- Conversión a póliza (% de cotizaciones que llegaron a emitirse — una póliza cancelada sigue contando como "llegó a emitirse", la cancelación es un evento posterior).
- Cartera vigente (pólizas vigentes vs. canceladas, prima total vigente).
- Comisiones (pendientes vs. comisionadas).
- Siniestros (por estado, valor total).

`dashboardService.getSummary()` (`src/domains/dashboard/services/dashboard.service.ts`) hace 5 queries agregadas (`count`/`sum` + `groupBy`) contra `quotes`/`policies`/`commissions`/`claims`. Corren **secuenciales, no con `Promise.all`** — encontrado como bug real durante la verificación: `tx` es una transacción sobre una única conexión Postgres, y lanzar varias queries a la vez en la misma conexión es comportamiento deprecado del driver `pg` (avisa en consola hoy, dejará de funcionar en `pg@9`). `getDashboardSummary()` exige `quote:read_all` — mismo nivel que ver comisiones de todos los agentes, no de un agente individual.

### 14.2 Derechos ARCO — Acceso, Rectificación, Cancelación, Oposición

Sin equivalente en el Excel — esto no es un dato de negocio del cotizador, es cumplimiento legal (LOPDP Ecuador), diseño propio. `arco_requests` (`src/db/schema/compliance.ts`) registra cada solicitud: `type` (`ACCESO`\|`RECTIFICACION`\|`CANCELACION`\|`OPOSICION`), `status` (`RECIBIDA`\|`EN_PROCESO`\|`COMPLETADA`\|`RECHAZADA`), `channel` (texto libre — cómo llegó el pedido, sin vocabulario fijo, mismo criterio que `ESTATUS` en las hojas `BASE_*` de cartera, EXCEL-AUDIT.md §4), notas de resolución, quién la registró y quién la resolvió.

Separación real de responsabilidad, no cosmética: cualquier agente puede **registrar** el pedido que el cliente le hizo (`client:read_pii`, `/cumplimiento/nueva` — busca al cliente por documento, tiene que existir ya en el sistema), pero **procesarlo** (rectificar, anonimizar, fijar oposición, marcar la solicitud como resuelta) exige `compliance:manage` (SUPERVISOR/ADMIN).

- **Acceso** — `arcoService.exportClientData()` trae *todo* el dato crudo ligado al cliente (datos propios, vehículos, grupos/miembros de salud, cotizaciones, pólizas, siniestros, consentimientos), sin resumir ni transformar: el titular tiene derecho a ver el dato tal cual está guardado.
- **Rectificación** — corrige nombre/razón social/email/teléfono directamente sobre `clients`.
- **Cancelación** — **nunca borra la fila**. Pólizas, comisiones y siniestros ligados a un cliente exigen retención legal (obligación regulatoria/tributaria de un intermediario de seguros), y el propio LOPDP exceptúa el borrado cuando hay una obligación legal de conservar el dato. Lo que sí pasa siempre: se redacta el contacto (`email`/`phone` → `"[ANONIMIZADO]"`, no hace falta para administrar una póliza ya emitida). El **nombre** solo se redacta si el cliente **nunca tuvo una póliza** — si tuvo alguna (vigente o cancelada), el nombre queda como identificación legal del historial. `clients.isAnonymized`/`anonymizedAt` marcan el resultado. **Esto es un default de ingeniería razonable, no asesoría legal** — antes de operar con clientes reales, un abogado de Delta debería confirmar el criterio de retención exacto para intermediarios de seguros en Ecuador.
- **Oposición** — hoy la app no tiene ningún pipeline de marketing/comunicación automatizado que "detener"; `clients.marketingOptOut` deja el flag listo para cuando lo haya, con su propia solicitud ARCO auditada.

Todo cambio (rectificar, anonimizar, fijar oposición) audita en `audit_logs` (`arco.*`) y marca la solicitud como `COMPLETADA` automáticamente — coherente con §9 ("cada acción crítica... va a `audit_logs`").

**Verificación:** dominio completo (KPIs + los 4 tipos de ARCO, incluidos ambos casos de Cancelación — con y sin póliza) probado con un script directo contra Postgres real, con aserciones explícitas sobre cada resultado (incluida la corrección del bug de `Promise.all`). La interacción de UI no se pudo confirmar en esta sesión — la extensión de automatización del navegador se desconectó (mismo patrón ya documentado antes en este proyecto); no se reintentó a ciegas, se dejó constancia acá en vez de simular una verificación que no ocurrió.

---

## 15. Catálogo de marcas de vehículo

El selector "Marca" de "Nueva cotización — Autos" era texto libre. El propio Excel **sí tenía** un dropdown ahí (`DATOS VH!D9`, con validación de datos tipo lista), pero su rango de origen fue borrado en algún momento de la vida del archivo — la validación quedó apuntando a `#REF!`, y no queda ningún nombre definido en el libro con un catálogo recuperable. No hay nada que "extraer" del Excel para esto — confirmado, no asumido.

Se compiló `vehicle_brands` (🌐 catálogo global, sin RLS, mismo trato que `insurers`/`coverages`) a partir del catálogo público real de marcas de Prodeseg (`/api/public/marcas`, ver §13.1 — 192 marcas, sin autenticación), filtrado a las ~66 relevantes para Autos LIVIANO/PICKUP (se excluyeron camiones pesados, motos y maquinaria que ellos cubren pero Cotizador Delta Seguros no cotiza) y ordenado por prevalencia real en el mercado ecuatoriano, no alfabético.

`listVehicleBrands()` (`src/actions/catalog.actions.ts`) se consulta directo, sin `withOrganization()` — es catálogo compartido, igual que la lista de aseguradoras. El formulario de nueva cotización (`NuevaCotizacionForm.tsx`) usa un `<select>` con el catálogo que, al elegir una marca, llena el campo de texto real (`name="brand"`) — el campo de texto sigue siendo la fuente de verdad y queda editable, así que "Otra (especificar abajo)" simplemente lo deja vacío para digitación manual. Ningún catálogo de marcas es exhaustivo para siempre; no se bloquea la cotización de una marca fuera de la lista.

**Verificación:** script directo confirma 66 marcas sin duplicados, consultable sin tenant. Confirmado en el HTML servido por el Server Component (`document.querySelectorAll('select')`) que el `<select>` trae las 66 opciones reales de la base más "Otra" — 68 en total. La interacción del `onChange` (copiar la marca elegida al campo de texto) no se pudo probar en vivo por el mismo problema de hidratación de §13 — el patrón de código es idéntico al ya usado (y solo parcialmente verificado por el mismo motivo) en `CedulaLookupButton.tsx`.

---

## 16. Referencia de precio a PatioTuerca (enlace, no integración)

Corrección a §13/§13.1: PatioTuerca **sí publica un avalúo real**, solo que en una página distinta a la del widget interactivo que está roto. En `ecuador.patiotuerca.com/precio/autos/{marca}/{modelo}/{año}` (con año incluido — la sola marca o marca+modelo no lo muestra) la página trae "Precio ideal / Precio más bajo / Precio más alto" calculado sobre sus propias publicaciones.

Revisando el HTML servido (`curl`, sin ejecutar JS) se confirmó que ese precio viene **incrustado en el payload de React Server Components de esa página**, no de una llamada a una API JSON separada — no hay nada limpio que llamar por HTTP. Traerlo por programa exigiría pedir una página por cada combinación marca/modelo/año y parsear el precio de adentro del marcado — eso es scraping de contenido que PatioTuerca genera y publica como propio, no una API pensada para terceros. Mismo criterio de todo este documento: no se construye ahí sin su autorización.

Lo que sí se construyó es un **enlace de referencia**, cero integración: en "Nueva cotización — Autos", junto a Valor comercial, un botón arma la URL a partir de lo que el agente ya escribió (marca/modelo/año) y la abre en pestaña nueva — el agente ve la página real de PatioTuerca con sus propios ojos, ningún dato viaja de vuelta a Cotizador Delta Seguros.

```
domains/shared/patiotuerca-link.ts    # buildPatioTuercaLink() — función pura, testeada
domains/shared/patiotuerca-index.generated.ts  # catálogo real de /precio: slug, nombre, publicaciones, años (reference-data/extract_patiotuerca_index.py)
components/shared/PatioTuercaReferenceLink.tsx
```

Patrón de slug de la URL confirmado navegando el sitio real (no adivinado): espacios y puntos se reemplazan por `+`, todo en minúsculas — `"Alfa Romeo"` → `alfa+romeo`, `"Corolla 1.2"` → `corolla+1+2`. Verificado con `find`/`read_page` contra los `href` reales de la página, no inferido del texto visible.

**Verificación:** 5 tests unitarios de `buildPatioTuercaUrl()` (incluye el caso real de Alfa Romeo Mito 2014 que motivó esto), confirmados contra las URLs reales visitadas. Botón confirmado renderizado y visible en el HTML servido por Next.js (`document.querySelectorAll('button')`). El `onClick` (armar la URL final y abrir la pestaña) no se pudo ejercitar en vivo por el mismo problema de hidratación ya reportado — mismo patrón de código (ref + `useState` + handler) que `CedulaLookupButton.tsx`, del que sí se verificó la parte servidor.

**Corrección posterior (2026-10-26) — el patrón de slug no era único.** El usuario reportó que no funcionaba con los CX de Mazda ni con modelos de letras y números pegados. Revisando el índice público de cada marca (`/precio/autos/{marca}`) contra los 950 modelos del catálogo: PatioTuerca separa letras y números en unos (`cx+5`, `bt+50`, `rav+4`, `tiggo+2`, `xc+40`) y no en otros (`a4`, `x3`, `320i`, `q5`), parte siglas (`c+hr`, `d+max`, `x+trail`, `wr+v`) y junta otras (`trailblazer`, `ridgeline`); `MAZDA3` es `3`; los `NEW/NUEVO/ALL NEW` del catálogo no existen ahí; las tildes rompían la URL (`RÍO` → `r+o`); y `GREAT WALL (GWM)`/`SSANGYONG (KGM)` son `great+wall`/`ssangyong`. Una URL con slug equivocado devuelve 200 pero sin precio (página vacía). Además, varios modelos solo existen por versión (`corolla+1+8`, nunca `corolla`). Comprobado: todo slug válido aparece en ese índice y los que no aparecen no tienen años con precio.

Ahora `buildPatioTuercaLink()` compara contra `patiotuerca-index.generated.ts` (los slugs reales por marca, generado por `reference-data/extract_patiotuerca_index.py` — solo lee los nombres de URL del índice público, no precios) ignorando separadores y tildes, probando también sin `NEW/NUEVO` y sin la marca pegada, y aceptando una versión más corta solo si el corte cae en un espacio (`FORTUNER 2G` → `fortuner`, pero `WINGLE5` no cae en `wingle` — ese número pegado es otro modelo). Si no hay coincidencia abre la lista de la marca con un aviso para elegir la versión, en vez de una página vacía; si la marca no está en PatioTuerca (Jaecoo, Forthing, Tata…) lo dice y no abre nada. Resultado sobre el catálogo: 459 modelos van directo a su página, 480 a la lista de la marca, 11 sin datos — antes, 148 de los que hoy funcionan generaban una URL vacía. 15 URLs nuevas verificadas en vivo con "Precio ideal". Si PatioTuerca agrega modelos, se vuelve a correr el script. Límite conocido: un modelo válido puede no tener el año pedido (p. ej. CX-5 2019); ahí PatioTuerca muestra la página vacía y el agente entra desde la página del modelo.

**Segunda corrección (2026-10-27) — fuente del índice: el catálogo de `/precio`.** El usuario reportó que seguían modelos mal mapeados y señaló `ecuador.patiotuerca.com/precio`. Esa página trae incrustado (payload RSC, `brandModelCatalogByTipo`) el catálogo completo que usa su propio cotizador: por tipo (autos, pesados…) cada marca, cada modelo/versión, cuántas publicaciones tiene y en qué años hay precio. Los slugs coinciden con los del índice por marca, pero el script anterior descartaba los modelos de solo 4 dígitos (Peugeot 2008/3008/5008, Ram 1500) creyendo que eran años, y no veía la guía de pesados (Chevrolet FVR/NLR, JMC N697). `extract_patiotuerca_index.py` ahora baja solo esa página y genera, por marca, `[tipo, slug, nombre, publicaciones, años]`, más el alias de cada marca del catálogo (`GREAT WALL (GWM)` → `great+wall` y `gwm`). La comparación ignora separadores sobre el texto sin espacios (`CHR` = `C-HR`, `TCROSS` = `T CROSS`) y elige, en este orden: el mismo modelo → el modelo base cuando el texto trae la versión (`HILUX 8G` → Hilux) → la versión más publicada con precio ese año cuando PatioTuerca no tiene el modelo a secas (`COROLLA` → Corolla 1.8, `GLC` → GLC 200). El modelo exacto gana aunque no liste el año: PatioTuerca promedia con años vecinos y suele mostrar precio (Golf 2020, Mazda 6 2020, Hilux 2005 verificados), mientras que una versión del año ("Golf GTI") puede valer muy distinto. Con el catálogo de Delta se evita mezclar modelos que empiezan igual (`COROLLA` no abre Corolla Cross, `TIGGO` no abre Tiggo 2). El aviso bajo el botón dice qué versión se abrió y, si el año no tiene publicaciones, sugiere los 3 años más cercanos que sí tienen. Resultado sobre los 950 modelos (año 2020): 573 abren una página de modelo (113 con el año listado, 460 sin él — muestra en vivo: los listados siempre traen precio, los no listados alrededor de la mitad, típicamente porque el auto no existía ese año), 366 la lista de la marca (verificado: PatioTuerca no los tiene — Mohave, Palisade, BYD Seal, Leaf, Fit…), 11 marcas sin datos. El índice pesa ~117 KB sin comprimir y va en el bundle del formulario (el botón tiene que abrir la pestaña en el mismo clic, si no el navegador la bloquea).

---

## 17. Renovación — buscar cotización anterior

Retoma una función que el Excel sí tenía y que había quedado como pendiente sin resolver en la auditoría (EXCEL-AUDIT.md §5): el macro `BUSCAR_BASE_VEHICULOS` traía datos de una cotización/vehículo anterior contra una "REFERENCIA" que el ejecutivo escribía a mano, por `VLOOKUP` con índice de columna sobre la tabla `BASE_VEHICULOS` (120 columnas con nombre). Se leyó esa tabla completa y se contrastó índice por índice contra el código real del macro — el mapeo completo queda documentado en EXCEL-AUDIT.md §5, no se adivinó ningún índice.

**Diferencia deliberada con el Excel:** el macro también copiaba, por cada referencia, la prima que las 13 aseguradoras habían cotizado la vez anterior (idx 50-107 de `BASE_VEHICULOS`) — una copia plana porque Excel no tiene una forma mejor de "recordar" una comparación pasada. Cotizador Delta Seguros no replica esa copia: la comparación completa de la cotización anterior ya vive, intacta, en sus propios `quote_options` — no hace falta duplicarla.

**Cómo funciona:** en "Nueva cotización — Autos", junto al botón "Buscar en SRI", un segundo botón "Buscar cotización anterior" busca por el documento ya escrito:

1. `renewalService.findPreviousVehicleData()` (`src/domains/clients/services/renewal.service.ts`) busca el cliente por `documentNumber`, toma su vehículo más reciente, y busca la póliza más reciente ligada a ese vehículo específico (`vehicle → quote_risks → quote_options → policies`).
2. Si encuentra vehículo, precarga Placa/Marca/Modelo/Año/Tipo/Color/Valor comercial/Extras/Rastreo/Ciudad — los mismos campos que ya llena a mano el formulario de cotización nueva.
3. Si además encuentra una póliza emitida para ese vehículo, precarga `previousInsurerId`/`previousPolicyNumber`/`previousExpiryDate` (columnas de `quotes` que ya existían en el esquema desde Fase 1 pero nunca se habían llenado) y pone `operationType` en `RENOVACION`.
4. Nunca bloquea el formulario — cliente nuevo, cliente sin vehículos, o vehículo sin póliza anterior son casos válidos que solo dejan menos precargado, nunca un error.

```
domains/clients/services/renewal.service.ts   # findPreviousVehicleData()
actions/renewal.actions.ts                    # findRenewalData() — audita como renewal.lookup (PII de un cliente ya existente)
components/shared/RenewalLookupButton.tsx
```

**Verificación:** script directo contra Postgres real — crea cliente + vehículo + póliza emitida (simulando "el año pasado"), confirma que `findPreviousVehicleData` trae exactamente esa placa/marca/modelo y esa aseguradora/póliza/fecha de vencimiento, y confirma que una cotización nueva creada con `operationType: RENOVACION` y esos `previousInsurerId`/`previousPolicyNumber` los guarda correctamente en `quotes`. Confirmado en el HTML real servido por Next.js que el botón, el select de Tipo de operación y los campos ocultos de aseguradora/póliza anterior están presentes. El clic en sí no se pudo probar en vivo por el mismo problema de hidratación ya reportado.

---

## 18. Cierre del "autocompletado chico" — provincia, fecha de nacimiento y modelo en cascada

Tres mejoras menores al llenado manual, agrupadas porque comparten el mismo criterio ya establecido en §13/§15/§16: nunca bloquear el formulario, y usar solo fuente real (nunca inventar ni "adivinar" un dato).

**Provincia según cédula.** El código de provincia real del INEC está codificado en los primeros 2 dígitos de la cédula ecuatoriana (01-24, el mismo rango que ya valida `isValidCedula`). `provinceFromCedula()` (`src/domains/lookup/cedula.validator.ts`) resuelve esos 24 códigos a nombre de provincia; `SriCedulaLookupAdapter` lo agrega al resultado `FOUND` sin ninguna llamada extra (es aritmética local, no otra consulta al SRI). `CedulaLookupButton` (ya usado en Autos y Salud) ahora también llena un campo informativo, de solo lectura y no enviable, "Provincia (según cédula)".

**Fecha de nacimiento → edad, en Salud.** El formulario de Salud pedía la edad del titular/dependientes como número suelto — se desactualiza cada año, y `insured_members.birth_date` ya existía en el esquema desde Fase 2 sin usarse. Ahora se pide fecha de nacimiento (`<input type="date">`) y `newHealthQuoteSchema` calcula la edad con un `.transform()` (`calculateAge()`, `src/domains/shared/age.ts`) — `health-quote.actions.ts` no cambió, sigue leyendo `titularAge`/`depNAge` como siempre.

**Modelo en cascada según marca, en Autos.** Mismo origen y mismo criterio que el catálogo de marcas (§15): la API pública de Prodeseg trae, además de `/api/public/marcas`, un endpoint hermano `/api/public/modelos?idM=<id de marca>` — mismo namespace `api/public`, sin autenticación, ya aceptado como fuente para este proyecto. Se consultó una sola vez para las 66 marcas ya curadas (950 modelos reales en total, exportados a `reference-data/vehicle_models.json`) y se sembró en una tabla nueva `vehicle_models` (🌐 global, sin RLS, FK a `vehicle_brands`) — igual que las marcas mismas, **no** se consulta en vivo en cada cotización: el cascadeo es puro cliente, sin depender de que Prodeseg esté disponible mientras el ejecutivo cotiza. Marcas que Cotizador Delta Seguros consolida en un solo nombre (`"GREAT WALL (GWM)"`, `"SSANGYONG (KGM)"`) fusionan los modelos de ambas entradas de Prodeseg, sin duplicados.

El campo Modelo sigue siendo texto libre (`required`, mismo `<input>` de siempre) — lo único nuevo es un `<datalist>` que se repuebla en el `onChange` de Marca con los modelos reales de esa marca, como sugerencias de autocompletado nativas del navegador. Si el modelo no está en la lista, se escribe a mano igual que "Otra" en Marca — ningún catálogo restringe la cotización.

```
db/schema/catalog.ts        # vehicleModels — FK a vehicleBrands, único (brandId, name)
db/seed.ts                  # seedVehicleModels() — lee reference-data/vehicle_models.json
actions/catalog.actions.ts  # listVehicleModelsByBrand() — una sola query, agrupada en memoria
```

**Verificación:** `provinceFromCedula` y `calculateAge` con tests unitarios (4 y 5 casos respectivamente, incluido el borde "hoy es el cumpleaños"/"recién nacido"). Los tres flujos completos (provincia persistida en el mensaje de estado, edad calculada y persistida en `insured_members`, catálogo de modelos agrupado por marca) se corrieron además con scripts directos contra Postgres real — incluido el caso de un dependiente recién nacido con `age = 0` (no confundido con "vacío", mismo bug de `""` vs `undefined` que el resto del proyecto). Seed de `vehicle_models` confirmado idempotente (950 filas, sin duplicar en una segunda corrida).

En navegador real (login con el usuario de desarrollo, sesión completa): **fecha de nacimiento → edad se confirmó de punta a punta** — se llenó `1988-05-20` como fecha de nacimiento del titular y se envió el formulario real (`<form action={serverAction}>`, funciona bajo el problema de hidratación de §13 porque usa el *fallback* nativo de POST progresivo, no un `onClick`); la comparativa resultante trajo 78 opciones reales de las 8 aseguradoras de Salud, calculadas con la edad correcta derivada de esa fecha. El catálogo de 66 marcas y el campo Modelo con su `<datalist>` se confirmaron presentes y correctos en el `<select>` real servido. El cascadeo en sí (el `onChange` que repuebla el `<datalist>` al elegir marca) **se probó y no disparó** — mismo `InvariantError: Expected a request ID... self.__next_r` de siempre, reproducido de nuevo en esta sesión, mismo bug de extensión ya reportado dos veces, no una regresión nueva. El botón "Buscar en SRI" (provincia) no se volvió a probar por ser el mismo tipo de control (`onClick`), ya con el mismo resultado documentado en §13.

---

## 19. Login con Microsoft — botón real + filtro de dominio

El provider `MicrosoftEntraID` ya estaba en `auth.ts` desde antes (§11.3), pero solo como *wiring* — sin credenciales configuradas nunca se registraba, y la página de login ni siquiera tenía un botón para lanzarlo. A pedido explícito del usuario se construyó la parte que sí depende de Cotizador Delta Seguros, dejando solo las 3 credenciales de Entra ID como lo único externo que falta:

- `src/app/(auth)/login/page.tsx`: un botón real "Iniciar sesión con Microsoft" que llama `signIn("microsoft-entra-id", { redirectTo: "/" })` desde un `<form action={...}>` (Server Action, no `onClick` — funciona bajo el problema de hidratación de §13). El botón **solo se muestra si `AUTH_MICROSOFT_ENTRA_ID_ID`/`_SECRET` ya están configuradas** (mismo criterio que el registro del provider en `auth.ts`: nunca se muestra un control que fallaría al primer clic) — mientras tanto, el texto explica que solo entrarán cuentas `@deltaseguros.com.ec` en cuanto estén.
- `src/domains/identity/microsoft-domain.ts`: `isAllowedMicrosoftEmail()`, función pura (testeada aparte de NextAuth) que valida el dominio del correo.
- `auth.ts`: nuevo callback `signIn` — Cotizador Delta Seguros es multi-tenant (§1b), así que "cualquier cuenta de Microsoft válida" no basta. Rechaza en dos casos, cada uno con su propio mensaje (en vez del "AccessDenied" genérico de Auth.js):
  1. El correo no termina en `@deltaseguros.com.ec` → `/login?error=dominio`.
  2. El correo sí es de Delta pero no existe todavía como fila en `users` → `/login?error=sin-acceso`. **No hay alta automática de cuenta en el primer login** — mismo criterio que el provider de desarrollo (`if (!user) return null`): solo entra quien ya fue sembrado. No existe todavía una pantalla de administración de usuarios que permita invitar/dar de alta una cuenta nueva desde la UI; añadirla es trabajo aparte, no incluido acá.

**Verificación:** 5 tests unitarios de `isAllowedMicrosoftEmail` (dominio exacto, mayúsculas, dominio distinto, dominio parecido pero no igual, `null`/`undefined`/vacío). Confirmado en el navegador real, con y sin credenciales configuradas (`.env.local` temporal, restaurado después): sin credenciales el botón no aparece y el texto explica el estado; con credenciales de prueba, el botón sí aparece. Los dos mensajes de rechazo (`?error=dominio`, `?error=sin-acceso`) confirmados renderizando el texto correcto vía `curl` sobre el HTML servido. El flujo OAuth real contra Azure no se pudo probar — Delta todavía no generó el `Tenant ID`/`Client ID`/`Client Secret` reales (§11.3, sigue siendo lo único pendiente de este lado).

**Corrección posterior (generalizar el chequeo de "existe y está activo"):** el `signIn` original solo aplicaba el caso 2 (correo sin fila en `users`) cuando `account.provider === "microsoft-entra-id"` — cualquier otro provider (en ese momento solo Google, sin credenciales) devolvía `true` sin pasar por ese chequeo. No era explotable (sin `organizationId` el RBAC de `rbac.service.ts` no otorga ningún permiso), pero el día que Google se activara, una cuenta de Gmail desconocida habría quedado "logueada" sin el mensaje claro de `?error=sin-acceso`. El chequeo de existencia/activo ahora corre para cualquier provider salvo `dev-login` (cuyo propio `authorize` ya lo garantiza); el filtro de dominio `@deltaseguros.com.ec` sigue siendo exclusivo de Microsoft — Google todavía no tiene una política de dominio definida (sigue en `README.md` → Próximos pasos).

---

## 20. Modo oscuro/claro — toggle manual

Los tokens de color para modo oscuro (`@media (prefers-color-scheme: dark)` + override `:root[data-theme]`) ya existían en `globals.css` desde antes de este cambio — el sitio ya respetaba el tema del sistema operativo automáticamente. Lo que faltaba, a pedido del usuario, era un control para forzarlo a mano y que se recuerde.

- `domains/shared/theme.ts`: `parseThemeValue()`/`nextTheme()` — funciones puras, testeadas aparte de React/DOM.
- `components/shared/ThemeToggle.tsx`: botón flotante (arriba a la derecha, en todas las páginas vía `layout.tsx`) que cicla **Sistema → Claro → Oscuro → Sistema**. "Sistema" es el default real y no guarda nada en `localStorage` — quien nunca toca el botón sigue el tema del SO tal cual, nunca queda "congelado" en lo que haya sido el tema del sistema la primera vez que abrió la página. Usa `useSyncExternalStore` (no `useState`+`useEffect`) para leer `localStorage`: es la herramienta correcta de React para sincronizarse con algo externo al render, y evita tanto el parpadeo de hidratación como el antipatrón de `setState` síncrono dentro de un efecto (que el linter del proyecto sí marca como error).
- `app/layout.tsx`: script que aplica el tema guardado **antes del primer paint** (si no, se ve un parpadeo del tema equivocado en cada carga, porque el HTML del servidor no puede saber qué hay en el `localStorage` del navegador). Tiene que ir como `<Script strategy="beforeInteractive">` de `next/script` — **no** un `<script>` a mano dentro de un `<head>` propio: se probó primero así y, aunque el HTML servido sí lo trae (confirmado por `curl`), el navegador nunca lo ejecuta bajo este App Router/Turbopack. `beforeInteractive` es la forma oficialmente soportada de garantizar código antes de la hidratación (`node_modules/next/dist/docs/.../script.md`).

**Verificación:** 4 tests unitarios de `theme.ts` (ciclo completo, valores basura caen a "system" sin lanzar). `npm run typecheck`/`lint`/`test`/`build` limpios. Confirmado en el navegador que el toggle server-rendered aparece correctamente y que forzar `data-theme="light"`/`"dark"` directamente en el DOM cambia instantáneamente los colores computados al token correcto (`getComputedStyle` confirmado pixel a pixel contra los valores de §7). **El clic del botón en sí no se pudo confirmar en vivo** — mismo problema de hidratación de §13, reproducido de nuevo, esta vez con evidencia nueva y más severa: probado tanto en `next dev` como en un build de producción real (`next build && next start`, no solo modo desarrollo), el mismo `InvariantError: self.__next_r` aparece en los dos, y en producción además aparece un segundo error de hidratación de React (`Minified React error #412`) que no se ve en dev. Esto confirma que el problema no es exclusivo del modo desarrollo — es el mismo bug de la extensión de automatización ya reportado dos veces, ahora con alcance más amplio del que se sabía: también rompe `next/script strategy="beforeInteractive"`, no solo los `onClick`.

---

## 20.1 Corrección importante: la CSP bloqueaba la hidratación, no la herramienta de automatización

**Lo que se creía:** desde temprano en este proyecto, cada feature con un `onClick` (Buscar en SRI, cascada de marca→modelo, el link de PatioTuerca, Buscar cotización anterior, el toggle de tema) quedó documentada como "no se pudo confirmar en vivo — problema de hidratación de la herramienta de automatización del navegador, ajeno a la app", reportado dos veces por `SendFeedback` como un bug de esa extensión específica.

**Lo que en realidad pasaba:** `proxy.ts` (desde el primer commit del proyecto, `82db87d`, 2026-09-01) manda una CSP con `script-src 'self' https://www.google.com/recaptcha/` — **sin** `'unsafe-inline'` ni nonce. El comentario que justificaba esto decía "hoy no hay scripts inline en el proyecto", asumiendo que la CSP solo afecta a scripts que el propio código de la app escribe. **Eso es falso**: Next.js siempre inyecta sus propios scripts inline — el bootstrap de hidratación (`self.__next_f.push(...)`, el que arma `self.__next_r`) — sin importar si la app tiene alguno. El navegador los bloqueaba en silencio (una violación de CSP no es un error de JavaScript, solo un `console.warn`, fácil de no ver a menos que se revise la consola a propósito) y React nunca terminaba de hidratar — en **cualquier navegador**, no solo en la herramienta de Claude en Chrome.

**Cómo se encontró:** el usuario probó la demo en su propio Chrome la noche antes de presentarla, reportó "le doy clic y no pasa nada", y esta vez sí compartió la consola del navegador — ahí aparecían las líneas `Executing inline script violates the following Content Security Policy directive 'script-src'...` una por cada script bloqueado, seguidas del mismo `InvariantError: Expected a request ID... self.__next_r` que se venía documentando como bug de la extensión.

**Fix** (`src/proxy.ts`, `src/app/layout.tsx`) — nonce de CSP por request, exactamente como lo documenta Next.js (`node_modules/next/dist/docs/.../content-security-policy.md`):
1. `proxy.ts` genera un nonce nuevo (`crypto.randomUUID()`) en cada request, lo agrega al `script-src` (`'nonce-<valor>' 'strict-dynamic'`) y al `style-src`, y lo manda también como header de **request** (`x-nonce`) además del de response.
2. `layout.tsx` lee ese header con `headers()` (Server Component, ahora `async`) y se lo pasa al `<Script nonce={nonce}>` del tema — Next.js aplica ese mismo nonce automáticamente a todos sus propios scripts inyectados, sin tocarlos uno por uno.
3. `'unsafe-eval'` solo bajo `NODE_ENV === "development"` (React lo necesita ahí para reconstruir stack traces del servidor en el navegador — no se usa en producción).

**Verificado:** confirmado con `curl` que el nonce del header `Content-Security-Policy` de una respuesta coincide exactamente con el atributo `nonce="..."` de los 26 `<script>` que trae esa misma respuesta (antes, cero de esos scripts tenía nonce y todos violaban la CSP). `npm run typecheck`/`lint`/`test`/`build` limpios — el build ahora marca todas las rutas como dinámicas (`ƒ`), esperado: un nonce distinto por request es incompatible con generación estática (el propio doc de Next.js lo advierte).

**Pendiente de re-verificar con esto arreglado** (todo lo que antes decía "no se pudo confirmar por el problema de hidratación" en §13, §15, §16, §17, §18, §19, §20 de este documento): Buscar en SRI, cascada de marca→modelo, el link de PatioTuerca, Buscar cotización anterior, el toggle de tema, y el botón de login con Microsoft en cuanto haya credenciales. Es la prioridad antes de la demo — ver el checklist que se le pasó al usuario en el chat.

---

## 21. Provincia del vehículo — selector real (Autos)

A pedido del usuario, que había encontrado `ecuadorapi.com` (API paga, real, con medición de uso — no un mockup) y quería usar su catálogo de provincias/cantones/parroquias. Investigación honesta antes de integrar nada: se leyó el `/api/schema/` completo (OpenAPI), no solo la lista de URLs de marketing — **ese catálogo geográfico no existe como endpoint consultable**, pese a que la descripción del servicio lo menciona. "Provincia"/"cantón"/"parroquia" solo aparecen como campos sueltos dentro de otras consultas (lugar de nacimiento por cédula, estado de vías por incidente), nunca como una lista propia.

Aparte: revisando el resto del catálogo de esa API (cédulas → domicilio, madre, padre, defunción, puntos de licencia; placas → dueños, multas de 4 organismos, fotos) se decidió **no** integrarla para nada de PII — mismo criterio que ANT/PatioTuerca en §13: no hay ninguna indicación de qué autorización tiene para redistribuir datos tan sensibles (dirección de domicilio, nombres de padres) de cualquier ciudadano, y usar eso socavaría el propio marco de cumplimiento LOPDP que tiene Cotizador Delta Seguros (§9, §14.2).

**Lo que sí se construyó:** ya existían las 24 provincias reales de Ecuador (catálogo INEC) desde "Provincia según cédula" (§18) — se exportó como `ECUADOR_PROVINCES` (ordenadas alfabéticamente) y se agregó un selector real de Provincia en "Nueva cotización — Autos", junto a Ciudad (que sigue siendo texto libre — no hay catálogo de cantones/ciudades confiable que ofrecer). Es dato del vehículo, no del cliente (`vehicles.province`, igual que `vehicles.city` — mismo patrón que el Excel real, "DATOS VH").

```
domains/lookup/cedula.validator.ts   # ECUADOR_PROVINCES — misma fuente que provinceFromCedula
db/schema/clients.ts                 # vehicles.province
db/migrations/0007_giant_energizer.sql
```

También se conectó al flujo de "Buscar cotización anterior" (§17): si el vehículo anterior tenía provincia guardada, se precarga igual que la ciudad.

**Verificación:** 3 tests unitarios de `ECUADOR_PROVINCES` (24 sin duplicados, provincias reales conocidas presentes, orden alfabético). Script directo contra Postgres real: crea un vehículo con `province: "Pichincha"` a través de `clientService.createClientWithVehicle` (el mismo camino que usa la Server Action) y confirma que se persiste tal cual. `npm run typecheck`/`lint`/`test`/`build` limpios.

---

## 22. Carátula comparativa — elegir varias aseguradoras (Autos)

Antes, "Descargar carátula PDF" siempre agarraba automático la más barata ya cotizada (equivalente a la hoja `CARATULA` del Excel, que también era de una sola aseguradora — "la recomendada"). A pedido del usuario: ahora se puede tildar varias aseguradoras `COTIZADO` en el comparador y el PDF trae una página completa por cada una elegida, mismo formato detallado que ya existía (no una tabla apretada) — decisión explícita del usuario entre las dos opciones posibles. Sin tildar nada, se mantiene el comportamiento de siempre.

- `caratula.service.ts`: `getCaratulaData(tx, quoteId, quoteOptionIds?)` — devuelve `{ ..., offers: CaratulaOffer[] }` en vez de una sola oferta. Sin `quoteOptionIds`, sigue el default (la más barata, `offers.length === 1`). Con la lista, trae exactamente esas opciones (filtradas a las de este riesgo y con prima calculada — nunca se incluye una `PENDIENTE_MANUAL`).
- `CaratulaDocument.tsx`: una `<Page>` por oferta en `data.offers`. El texto de saludo/encabezado cambia singular↔plural según `offers.length > 1` — "nuestra mejor oferta" + "ASEGURADORA RECOMENDADA" cuando es una sola, "las siguientes opciones cotizadas... para que usted elija" + "ASEGURADORA — {nombre}" (sin "recomendada", no tiene sentido cuando hay varias) cuando son varias.
- `api/quotes/[quoteId]/caratula/route.ts`: lee `?quoteOptionId=A&quoteOptionId=B` (repetible) de la query string; el nombre del archivo descargado cambia a `caratula-comparativa-{código}.pdf` cuando hay más de una.
- `components/quoting/AutosComparisonView.tsx`: componente cliente nuevo (antes la tabla vivía directo en el Server Component de la página) — tilda casillas solo en filas `COTIZADO` (no se puede comparar una `PENDIENTE_MANUAL` sin prima), arma el link de descarga con los `quoteOptionId` tildados, y el texto del botón cambia a "Descargar carátula comparativa (N)" cuando hay más de uno elegido.

**Verificación:** el `tsx` con el que corro scripts directos no puede importar `@react-pdf/renderer` (`ERR_PACKAGE_PATH_NOT_EXPORTED` en `@react-pdf/hyphenate` — incompatibilidad de resolución de módulos ESM de Node con ese paquete específico, no del código de este proyecto; el bundler real de Next.js sí lo resuelve bien). Se verificó entonces por el camino real: un script crea una cotización de Autos real contra Postgres, y se pidió el PDF por HTTP real (con sesión real, no simulada) en los dos modos — sin selección (`GET .../caratula`) y con las 2 opciones reales con prima (Latina + Cóndor, `?quoteOptionId=...&quoteOptionId=...`). Confirmado con `pdfinfo`/`pdftotext`: el PDF sin selección trae 1 aseguradora con el texto singular; el comparativo trae **las dos** aseguradoras correctas, cada una con su propio encabezado y el texto plural. `npm run typecheck`/`lint`/`test`/`build` limpios.

Nota aparte, no relacionada con este cambio: el PDF de una sola aseguradora ya ocupaba 2 páginas físicas antes de este cambio (el bloque ACLARATORIO se corre a una segunda hoja por desborde de contenido en A4) — comportamiento preexistente, no una regresión de esto.

---

## 23. Shell de navegación real — adaptado del MVP visual

A pedido del usuario: `Cotizador-Delta-MVP-visual.html` (la maqueta original aprobada, sin funcionalidad real) se adapta a la app de verdad — topbar con logo + nav horizontal + avatar, y sidebar agrupado, en vez del solo-topbar simple que había desde §19/§20.

- `public/delta-logo.png`: el logo real de Delta, extraído del PNG en base64 que ya traía el mockup (no se generó de nuevo ni se inventó).
- `domains/shared/initials.ts`: `initialsFrom(fullName, email)` — 2 iniciales para el avatar del topbar (mismo estilo del mockup, "RE" de "Richard Escobar"), con test unitario. `lib/auth.ts` ahora expone `fullName` en `AppSession` (ya viajaba en la sesión de NextAuth vía `user.name`, no hacía falta agregar nada del lado del provider).
- `components/shared/AccountMenu.tsx`: pasa de ícono de engranaje flotante (§20/§20.1) a avatar circular con iniciales, en su lugar natural dentro del topbar — mismo contenido de menú (tema/correo/cerrar sesión).
- `components/shared/DashboardNav.tsx`: `TopNavLinks`/`SidebarNav`, componentes cliente nuevos que usan `usePathname()` para el estado "activo" — topbar con tinte claro (`bg-accent-100`, como el mockup), sidebar con navy sólido (`bg-delta-navy`, también como el mockup — dos tratamientos visuales distintos a propósito, igual que la maqueta).
- `app/(dashboard)/layout.tsx`: reconstruido con la estructura topbar+sidebar. Los links son los reales del sistema, no el listado completo del mockup — se dejaron afuera "Vida & Patrimonio" (línea de negocio que no existe), "Emisiones"/"Renovaciones" como páginas propias (emisión y renovación ya existen, pero como acciones dentro de una cotización/póliza, no listados separados), "Ejecutivos" y "Configuración" (no hay pantalla de administración todavía) — un link muerto es peor que un sidebar más corto pero 100% real.
- `components/quoting/AutosComparisonView.tsx`: la fila con la prima más barata ahora tiene el mismo tratamiento visual del mockup — fondo con tinte de acento (`bg-accent-100`, equivalente a `.best-col`) y una insignia navy "★ Mejor opción" (equivalente a `.best-tag`) en vez de un simple "★" suelto en el texto.

**Verificación:** confirmado en el HTML servido por una sesión real (login real, no simulado) que el logo, el nav del topbar, el sidebar agrupado y el avatar con las iniciales reales del usuario sembrado ("Agente de prueba" → "AP") aparecen correctos. Confirmado también que el estado "activo" del nav se resuelve bien en el HTML servido por el servidor — sin depender de que hidrate ningún JS — en `/dashboard` (Resumen con tinte claro) y en `/cartera` (Cartera con navy sólido), cada ruta marcando el link correcto. `npm run typecheck`/`lint`/`test`/`build` limpios (49 tests, incluye los 5 nuevos de `initials.ts`).

**Pendiente, no cubierto en esta pasada** (el resto del mockup — tarjetas KPI con estilo "PASO X de 3", el formulario de Nueva cotización con el look de `form-grid`/`card-head`, la vista previa de la carátula con el estilo `proposal-doc`) — el shell de navegación y el comparador eran el cambio de mayor impacto visual; el resto de páginas ya heredan los tokens/colores correctos por estar todas usando `--surface`/`--border`/etc., pero no tienen el tratamiento más elaborado de tarjetas con pill de paso. Se retoma si el usuario lo pide.

---

## 24. Multi-riesgo (Riesgo 1-4), borrador y "Mis cotizaciones" — Autos

Investigación previa en `COTIZADOR DELTA-1.xlsm` (Excel más reciente que el ya auditado, mismo motor de 13 aseguradoras — confirmé que LIBERTY sigue en las macros, nada cambió ahí) que resolvió varios pendientes que el usuario preguntó directamente:

- **"Riesgo 1, 2, 3..." (por qué no lo teníamos):** el Excel real usa 4 botones de radio (`OptionButtonR1`..`R4`) que solo escriben `"RIESGO N"` en una celda (`DATOS VH!H69`) — el resto son validaciones de datos condicionales (`$H$69="RIESGO 2"`, etc.) que muestran/ocultan un segundo/tercer/cuarto bloque de campos de vehículo. **El dato ya vivía en nuestro propio esquema desde la Fase 1** (`quote_risks.risk_number`, pensado para 1-4) — nunca se construyó la parte de formulario/servicio que lo usara; siempre se creaba con `riskNumber: 1` fijo. Era más chico de lo que parecía: no hizo falta ninguna tabla nueva.
- **Campo "FUENTE":** confirmado en `INFO GENERAL!T15:T43` — es una lista cerrada de 29 personas (colegas/referidores reales: Catalina Alvear... Sarita Gallegos), no texto libre ni aseguradoras. Hay además un campo separado, "EJECUTIVO" (`INFO GENERAL!Y15:Y19`, 5 agentes de ventas), que hoy no existe en Cotizador Delta Seguros — pendiente para otra pasada (item de la lista de prioridades del usuario, no cubierto en esta).
- **Portada / Carátula AM:** sin contenido de celda extraíble — son imágenes/formas flotantes (`openpyxl` no las lee), no hay una plantilla de texto que copiar de ahí.

**Lo que se construyó:**

- `db/schema/quoting.ts`: `quotes.modality` (ANUAL/POR_KM) — antes solo vivía en cada `quote_option`, así que un borrador guardado sin correr el comparador no tenía dónde recordar cuál había elegido el agente.
- `domains/clients/schemas/client.schema.ts`: `newAutoQuoteSchema` reemplaza `newClientVehicleSchema` — Riesgo 1 sigue siendo obligatorio (`.refine()`), Riesgo 2/3/4 son bloques enteros opcionales (`plateN` decide si "cuentan", mismo espíritu que `dep1Age`/`dep2Age` de Salud) — `.transform()` arma `vehicles[]` en el mismo orden.
- `clientService.createClientWithVehicles()` / `quoteService.createAutoQuote()`: ahora crean 1-4 vehículos/riesgos en un solo submit, no uno fijo.
- `caratula.service.ts`: con una cotización de varios riesgos, `getCaratulaData()` resuelve el riesgo correcto **a partir de las opciones seleccionadas** (join por `quote_risk_id`), no siempre "el riesgo 1" — evita mezclar el vehículo equivocado en el PDF si el agente eligió aseguradoras del Riesgo 2.
- **"Guardar borrador"** (`saveAutoQuoteDraft`): mismo parseo/creación que "Generar comparativa", pero sin correr el motor de las 13 aseguradoras — la cotización queda en `status: BORRADOR` (ya era el default, nunca se usaba de verdad) y redirige a la lista en vez de a la comparativa.
- **`runQuoteComparison`**: retoma un borrador y corre el comparador — salta cualquier riesgo que ya tenga opciones (`runComparisonForRisk` no es idempotente, insertaría filas duplicadas si se llama dos veces).
- **`/cotizar/autos`** ("Mis cotizaciones"): sin esto, "Guardar borrador" era un callejón sin salida — lista de trabajo personal del agente (filtrada por `agentId`, no toda la organización), con el estado de cada cotización y un link para continuar o ver.
- UI: pestañas "Riesgo 1"/"Riesgo 2"/"+ Añadir riesgo" en el formulario (hasta 4, como el Excel) — los bloques no activos quedan montados con `hidden`, no desmontados, para no perder lo ya escrito si el agente cambia de pestaña. `components/quoting/VehicleRiskFields.tsx` es el bloque reusable para Riesgo 2/3/4 (Riesgo 1 se queda inline porque "Buscar cotización anterior" necesita escribirle desde afuera). El comparador (`AutosComparisonView.tsx`) ahora agrupa por riesgo, cada uno con su propia selección de carátula.

**Verificación:** script directo contra Postgres real — crea una cotización de 2 riesgos (Toyota Corolla + Chevrolet Spark) como borrador, confirma `status: BORRADOR` y 0 `quote_options` todavía; corre `runQuoteComparison` y confirma 13 opciones por riesgo (26 en total); confirma que pedir la carátula con una opción del Riesgo 2 trae el vehículo del Riesgo 2 (no el 1), y que sin selección sigue yendo al Riesgo 1 por default; confirma que la cotización aparece en la consulta de "Mis cotizaciones". Confirmado también en el HTML real servido (login real) que el formulario trae las pestañas de riesgo, "Guardar borrador" y "Generar comparativa", y que `/cotizar/autos` muestra la lista. `npm run typecheck`/`lint`/`test`/`build` limpios.

## 25. FUENTE real, portada de marca en la carátula y "Formas de pago"

Tres pendientes puntuales de la lista de 12 observaciones del usuario ("toma 9, en 10 sí usa las portadas, 11 tabla realízala" — ítems 9/10-11/8 de esa lista), resueltos en una sola pasada:

- **FUENTE (ítem 9):** confirmado el rango exacto de la validación de datos real — `DATOS VH!H14` apunta a `INFO GENERAL!$T$15:$T$43` (29 nombres), no al segundo bloque `T50:T62` que tiene el mismo encabezado "FUENTE" pero ninguna validación de datos lo usa. Se agregó `quote_sources` (`db/schema/clients.ts`) — a diferencia de `vehicle_brands`, esta SÍ es tenant-scoped (`organization_id` + RLS, `migrations/rls/0005_quote_sources.sql`): es la nómina propia de Delta, no un catálogo que otro tenant de Cotizador Delta Seguros deba ver. Sembrado en `seed-dev.ts` (no en `seed.ts`, que es cross-tenant), con `clients.source` sin cambios (sigue texto libre, soporta "Otra"). UI: mismo patrón `<select>` + input de respaldo que ya existía para Marca, en `NuevaCotizacionForm.tsx` **y** `NuevaCotizacionSaludForm.tsx` (Salud ya tenía `source` en su schema pero nunca se había renderizado en el formulario — gap encontrado de paso).

  **Corrección a lo que decía la §24 sobre "EJECUTIVO":** existe de verdad (`DATOS VH!D8`, lista `INFO GENERAL!$Y$15:$Y$19`, 5 nombres) — confirmé la validación de datos real, no es un campo redundante con el agente autenticado. **Actualización posterior:** se construyó, pero no como lista aparte editable en Configuración (ese patrón quedó descartado a pedido de Delta) — `listQuoteExecutives(branch)` en `catalog.actions.ts` lo trae directo de los usuarios activos del sistema que ven ese ramo (`users.isActive` + `arrayContains(users.branches, [branch])`), para no mantener dos listas de personas que se podían desincronizar.

- **Portada real en el PDF (ítem 10/11):** las imágenes de portada SÍ existen — están embebidas como floating images en el `.xlsm` (`xl/media/imageN.jpeg`, invisibles para `openpyxl` por ser DrawingML, pero extraíbles directo con `unzip` porque un `.xlsm` es un ZIP). `image28.jpeg` es la portada real de Autos — coincide exactamente con el PDF de ejemplo que el usuario compartió por WhatsApp (mismo eslogan, mismo pie de página, copyright 2025); `image25.png` es un diseño anterior (mascota robot, copyright 2023) que ya no se usa. `image60.jpeg` es la portada real de Salud/AM ("Cotización Seguro Médico") — responde la pregunta del ítem 11 sobre "carátula AM": sí existe una plantilla real, solo que **el PDF de Salud en sí todavía no existe** (no hay `getCaratulaData`/ruta equivalente para Salud) — image60.jpeg queda copiada en `pdf/assets/portada-salud.jpg` lista para cuando se construya esa pieza.

  Ambas imágenes vinieron a `domains/quoting/pdf/assets/` (leídas una vez a un `Buffer` al cargar el módulo — más simple y más seguro para el tracing de archivos de Next en producción que pasarle una ruta a `<Image>` en cada request). `CaratulaDocument.tsx` ahora antepone una `PortadaPage` de tamaño custom (578×915pt, el aspect ratio real de `image28.jpeg` a 220dpi — no A4 recortado, para no perder ningún pixel del diseño real) a las páginas de oferta existentes, con el nombre del cliente y una vigencia superpuestos en los huecos reales de la plantilla (entre el eslogan y el auto, y entre el auto y los íconos sociales — coordenadas ajustadas a ojo contra un render real, no medidas de diseño exactas). La vigencia (`coverPageValidity` en `CaratulaData`) es **hoy → hoy + 1 año**, una proyección razonable para una cotización ANUAL — no existe todavía una fecha de póliza real a esta altura del flujo (eso lo fija Emisión), así que no se fabrica un dato que no tenemos.

- **"Formas de pago" (ítem 8):** el PDF de ejemplo real muestra 6/9/12 meses con tarjeta **sin ningún recargo** (verificado: `total / n` cuadra exacto contra los 6 valores de ejemplo) — no hay tasa de interés real por aseguradora en el sistema todavía (`payment_options`/`quote_option_coverages` ya existen en el esquema desde Fase 1 para ese dato, sin usar), así que se agregó como una cuenta directa en `CaratulaPage`, no como una tabla que dependa de datos que no tenemos.

  **Tabla de coberturas (mismo ítem 8, la grilla "Sí otorga"/montos/deducibles):** revisando el PDF de ejemplo real, esos valores (ej. RC $80.000 en una aseguradora, $40.000 en otra, para el mismo vehículo) varían por cotización, no son un dato fijo por aseguradora — confirma que `quote_option_coverages` (por `quote_option_id`, no por `insurer_id` a secas) es efectivamente el modelo correcto, ya en el esquema desde Fase 1. Completar esa grilla necesita una UI de captura manual que hoy no existe (nadie tipea todavía "Sí otorga"/montos por aseguradora en ningún formulario) — es una pieza más grande que lo que cabía en esta pasada; se completó sí el catálogo `coverages` a las 18 filas reales (agregadas las 4 que faltaban: Concesionarios, Air-bag, Licencia caducada, Cobertura pacto Andino) para que esa UI, cuando se construya, no tenga que redescubrir el catálogo.

**Verificación:** creado un cliente/vehículo/cotización real contra Postgres (mismos datos del PDF de ejemplo: KARLA ROBLES, JEEP CX-30, FUENTE "DIEGO VIERA"), corrida la comparación real (Latina/Cóndor calculan, el resto queda `PENDIENTE_MANUAL` como siempre), y descargado el PDF por HTTP con una sesión real (`dev-login`) contra el servidor corriendo — confirmado visualmente (renderizado a PNG con `pdftoppm`) que la portada real se ve completa, sin distorsión, con el nombre y la vigencia legibles y sin superponerse a ningún elemento de la imagen; confirmado en el texto del PDF (`pdftotext`) que "Formas de pago" calcula bien 6/9/12 meses. HTML real servido confirma el `<select>` de Fuente con los 29 nombres reales en Autos y en Salud. `npm run typecheck`/`lint`/`test`/`build` limpios.

## 31. Corrección: Salud SÍ aplica 0.5% Seguro Campesino + un cargo fijo ("OTROS CARGOS")

Investigando cómo armar la carátula de Salud (§32), encontré que la conclusión anterior de este documento (§2.4 de `EXCEL-AUDIT.md`: "ninguna hoja de Salud aplica... Seguro Campesino") **es incorrecta**. Esa búsqueda anterior fue por referencias a las celdas compartidas `INFO GENERAL!E37/E38/E39` (el mecanismo de impuestos de Autos) y no encontró nada — pero `OFERTA AM` (la hoja que se imprime junto a `CARATULA AM`, confirmado en la macro real `IMPRIMIR_OFERTA_AM`) tiene el 0.5% escrito **directo en la fórmula** (`=SUBTOTAL*0.5%`), sin pasar por esas celdas compartidas, así que esa búsqueda no lo podía encontrar.

Verificado celda por celda para las ~107 columnas de plan de `OFERTA AM`, con cada fórmula de prima referenciando directo la hoja de la aseguradora real (`=IF(..., BMI!D9, ...)`, `=IF(..., SALUDSA!E8, ...)`, `=IF(..., PRO!C8, ...)`, etc. — nunca una suposición de qué columna correspondía a qué aseguradora):

| Aseguradora | OTROS CARGOS (fijo) | 0.5% Campesino |
|---|---|---|
| BMI | $80.00 | Sí |
| SALUDSA | $28.32 | Sí |
| SALUD (genérica) | $28.32 | Sí |
| CONFIAMED | $0.00 | Sí (igual aplica, aunque el cargo sea 0) |
| HUMANA | $0.00 | Sí |
| PRO | $36.00 | Sí |
| VB | $36.00 | Sí |
| BUPA | — | — (100% manual, `EXCEL-AUDIT.md` §2.3 — no pasa por este motor) |

Fórmula real: `PRIMA TOTAL = (prima_neta + otros_cargos) × 1.005`.

**Corrección aplicada:** `health-comparison.service.ts` ahora calcula `emissionFeeCents` (el cargo fijo — se reusa ese campo del esquema, ya existía sin usar en Salud, mismo concepto que "Derechos de emisión" en Autos) y `campesinoCents` (0.5% del subtotal), y `totalPremiumCents` pasa a ser `neto + cargo + campesino` en vez de solo `neto`. Esto afecta a **toda cotización de Salud existente** en el sistema — cualquier prima ya mostrada estaba entre $0 (Bupa, sin cambio) y ~5% por debajo de la real, según la aseguradora.

**Verificación:** cotización real de un titular de 30 años (Sierra) corrida contra las 7 aseguradoras automáticas — confirmado con aritmética exacta (`neto + cargo + round((neto+cargo)*0.005) === total`) para las 30 combinaciones de plan resultantes, sin un solo error de redondeo. `npm run typecheck`/`lint`/`test`/`build` limpios.

**Pendiente** (de la lista de 12 observaciones del usuario, ya solo queda esto): carátula en PDF para Salud (no existe todavía, solo Autos) — la portada real (`portada-salud.jpg`) ya está copiada al proyecto, lista para cuando se construya.

## 26. Macro con nombre desactualizado (ítem 12), KPI real del dashboard (ítem 3) y "Vida & Patrimonio" en el sidebar (parte del ítem 4)

- **"Lee las macros e identifica algún flujo que esté incorrecto" (ítem 12):** encontrado un caso real. El módulo VBA tiene subs `LIBERTY_MOSTRAR_OCULTAR`/`LIBERTY_TR_PT`/`LIBERTY_AMPARO` (con shapes `SILIBERTY`/`NOLIBERTY`) para la 6ª aseguradora de Autos — pero el dato real de esa posición, `DATOS OFERTA!H5`, dice **"ATLANTIDA"**, no "Liberty". Confirmé que la mecánica sigue funcionando bien (`LIBERTY_MOSTRAR_OCULTAR` togglea `OFERTA!W:Y`, exactamente las 3 columnas de la 6ª posición, la misma que `DATOS OFERTA!H5`) — no es un bug funcional, las columnas correctas se togglean igual. Es nomenclatura vieja: en algún momento Delta cambió de partner en esa posición (de Liberty Seguros a Atlántida Seguros), actualizó la hoja de datos, pero nunca renombró el módulo VBA ni los shapes de los botones. No afecta a Cotizador Delta Seguros — nuestro catálogo `insurers` ya dice `ATLANTIDA`, tomado del dato real (`DATOS OFERTA!H5`), no del nombre viejo en el código. Vale la pena que alguien en Delta lo sepa si algún día tocan ese módulo VBA. Búsqueda adicional de shapes duplicados/mal referenciados entre las ~300 subs del archivo no encontró otro caso — los aparentes "mismatches" de un primer escaneo automático eran todos nombres de plan (SIGMA, INNOVA, GMM...) que no contienen el nombre de la aseguradora por diseño, no bugs.

- **KPI real del dashboard (ítem 3):** la maqueta (`Cotizador-Delta-MVP-visual.html`, ya usada como referencia para el asistente por pasos) tiene una fila `.kpi-row` de 4 tarjetas con datos de ejemplo (86 cotizaciones, ↑12%...). `dashboard.service.ts` ya calculaba KPIs reales pero sin el estilo ni el corte "este mes vs. mes anterior" de la maqueta. Se agregó ese corte con datos reales de Postgres — cotizaciones y pólizas emitidas este mes vs. el anterior, comisión generada este mes (join a la póliza que la originó, porque `commissions` no tiene fecha propia — EXCEL-AUDIT.md §2.5), y renovaciones próximas (pólizas VIGENTE con `endsAt` en los próximos 30 días). El % de cambio es `null` (no un `0%` fabricado) cuando no hay mes anterior contra qué comparar. Estilo restyleado para que la primera fila del dashboard coincida con la maqueta (`Kpi` en `dashboard/page.tsx`), sin tocar las tarjetas/desgloses de abajo que ya eran reales y siguen vigentes.

- **"Vida & Patrimonio" en el sidebar (parte del ítem 4):** la maqueta la trae como primer grupo de Cotizador; el Excel no tiene ninguna macro ni hoja para ese ramo (`PRODUCTOS` solo prende `VEHICULOS`/`ASISTENCIA_MEDICA`). Se agregó como link deshabilitado ("Pronto", mismo patrón que "Back-office") en vez de fabricar una pantalla de un ramo que Cotizador Delta Seguros no cotiza todavía — `SidebarNav` (antes solo `TopNavLinks`) ahora también soporta `disabled`. El resto del sidebar (Cotizador/Gestión/Cumplimiento) ya había sido re-evaluado contra el Excel real en §23 — sigue sin "Emisiones"/"Renovaciones"/"Ejecutivos"/"Configuración" como páginas propias porque ninguna existe todavía, mismo criterio.

**Verificación:** `npm run typecheck`/`lint`/`test` limpios; HTML real servido (sesión `dev-login`) confirma los 4 KPI nuevos con valores reales (0 en este entorno de desarrollo recién limpiado, con el fallback "vs. mes anterior" en gris en vez de un porcentaje inventado) y "Vida & Patrimonio" con el badge "Pronto" en el sidebar.

## 27. Buscador del topbar (ítem 5)

El usuario eligió explícitamente que fuera funcional ya, no un "Pronto" — busca por nombre/razón social/documento del cliente o por placa del vehículo (`domains/search/services/search.service.ts`), con el mismo criterio de scope que `listMyAutoQuotes`/`listMyCommissions`: sin `quote:read_all` (AGENTE) queda acotado a los clientes con `assignedAgentId` propio; con ese permiso (SUPERVISOR/ADMIN) busca en toda la organización. No existe (ni se pidió) una pantalla de "perfil de cliente" — el resultado en `/buscar` es una lista de clientes que coinciden, cada uno con links directos a lo que sí existe: sus pólizas (`/cartera/[policyId]`) y sus cotizaciones (`/cotizar/autos|salud/[quoteId]/comparar`). El campo del topbar es un `<form method="GET">` nativo a `/buscar?q=` — sin JS ni Server Action, alcanza para un campo de texto simple y funciona sin depender de que el cliente tenga JS habilitado.

**Verificación:** creado un cliente/vehículo/cotización real, confirmado por HTTP (sesión `dev-login` real) que buscar por apellido, por cédula completa y por placa exacta encuentran el mismo cliente con su cotización enlazada, y que un texto sin coincidencias muestra "Sin coincidencias" en vez de una lista vacía silenciosa. `npm run typecheck`/`lint`/`test`/`build` limpios.

## 28. Campo "Ejecutivo" (distinto de "Fuente")

Confirmado en §26: `DATOS VH!D8` ("EJECUTIVO:") es un dropdown real y separado de `H14` ("FUENTE:"), con su propia lista de validación de datos (`INFO GENERAL!$Y$15:$Y$19`, 5 nombres) — no es un campo redundante con el agente autenticado (`quotes.agentId`), es quién de Delta gestionó la venta, que puede no ser la misma persona que cargó la cotización en el sistema. Mismo patrón exacto que `quote_sources` (§26): tabla tenant-scoped nueva `quote_executives` (con RLS), columna `clients.executive` como texto libre (soporta "Otra"), sembrado en `seed-dev.ts` con los 5 nombres reales, `listQuoteExecutives()` en `catalog.actions.ts`, y el mismo `<select>` + input de respaldo en ambos formularios (Autos y Salud) al lado del de Fuente.

**Verificación:** creado un cliente real con `source: "DIEGO VIERA"` y `executive: "STEFANY LOPEZ"` contra Postgres — confirmado que ambos campos se guardan de forma independiente (no se pisan entre sí). HTML real servido confirma el `<select>` de Ejecutivo con los 5 nombres reales en Autos y en Salud. `npm run typecheck`/`lint`/`test`/`build` limpios.

## 29. Matiz de texto de renovación en la carátula

Texto real de la hoja `CARATULA!C14` — no redactado de nuevo: `=IF('DATOS VH'!$B$4="COTIZACIÓN", 'INFO GENERAL'!$G$9, 'INFO GENERAL'!$G$12)`. `G9` (cotización nueva) es el texto que ya usábamos ("nos permitimos poner en su consideración nuestra mejor oferta..."); `G12` (renovación) es distinto y hasta ahora no se usaba: *"La presente tiene por objeto recordarle que el día {DIA} de {MES} de {AÑO} vence la póliza en {ASEGURADORA} y que otorga cobertura al vehículo de su propiedad, por tal razón nos permitimos poner en su consideración nuestras mejores ofertas del mercado ecuatoriano."* — con `{DIA}/{MES}/{AÑO}` y `{ASEGURADORA}` armados por fórmula real (`INFO GENERAL!F26:F28` extraen día/mes/año de `DATOS VH!H20`, que es `INICIO VIGENCIA + 1 año`; `DATOS VH!D18` es la aseguradora anterior).

`getCaratulaData()` arma esto con datos que ya existían en `quotes` desde el asistente por pasos (§24: `operationType`, `previousInsurerId`, `previousExpiryDate`) — no hizo falta ningún campo nuevo. Nuevo campo `CaratulaData.renewal`: `null` si es NUEVA o si falta cualquiera de los dos datos de la póliza anterior (nunca arma la frase con un hueco tipo "vence la póliza en -"). `CaratulaPage` ahora separa el label fijo "De nuestra consideración:" (antes venía pegado al texto variable) del cuerpo, que cambia según `data.renewal`.

**Verificación:** creada una cotización RENOVACION real (aseguradora anterior ATLANTIDA, vencimiento 2026-10-15) y descargada la carátula por HTTP — el PDF real dice *"...recordarle que el día 15 de octubre de 2026 vence la póliza en ATLANTIDA..."*, con la fecha en español bien formada. Creada también una cotización NUEVA con el mismo cliente para confirmar que no hay regresión — sigue el texto de siempre. `npm run typecheck`/`lint`/`test`/`build` limpios.

## 30. UI de captura manual de coberturas (ítem 8, la mitad que faltaba)

La grilla "Sí otorga"/montos/deducibles por aseguradora del PDF de ejemplo real resultó ser, al revisarla (§26), un dato **por cotización**, no un catálogo fijo por aseguradora (RC variaba entre $40.000 y $80.000 para el mismo vehículo según la aseguradora) — confirma que `quote_option_coverages` (ya en el esquema desde Fase 1, sin usar) es el modelo correcto: una fila por cobertura × opción de cotización, no por aseguradora a secas.

**Lo que se construyó:**

- `quote_option_coverages` ahora tiene un índice único `(quote_option_id, coverage_id)` — hace falta para el upsert (cargar/corregir sin duplicar filas, mismo criterio que `comparisonService.setManualPremium`, que también permite corregir la prima manual ya guardada antes de emitir).
- `quote-coverage.service.ts`: `listForOption()` trae las 18 coberturas reales con `LEFT JOIN` contra lo ya guardado (default `granted: false` si nadie cargó nada — nunca se omite una fila del catálogo); `saveForOption()` hace el upsert de las 18 de una.
- `quote-coverage.actions.ts`: el nombre de cada campo del formulario codifica el tipo real de la cobertura (`granted_{id}` para BOOLEAN, `amount_{id}` para AMOUNT, `text_{id}` para TEXT) — el tipo se revalida contra el catálogo real en el servidor, nunca se confía en qué campos manda el formulario. Para TEXT, escribir literalmente "No otorga" se guarda como texto real pero `granted: false` (igual que el ejemplo real de Delta: "Auto sustituto: No otorga" es información, no un campo vacío).
- Página nueva `/cotizar/autos/[quoteId]/opciones/[quoteOptionId]/coberturas` — una fila por cobertura con el campo correcto según su tipo. Link "Coberturas" agregado en el comparador (`AutosComparisonView.tsx`), al lado de "Emitir póliza", para cualquier opción ya `COTIZADO` (aplica tanto a Latina/Cóndor con motor real como a las 11 manuales).
- `getCaratulaData()`/`CaratulaDocument.tsx`: si una oferta tiene coberturas cargadas, el PDF agrega una sección "DETALLE POR COBERTURA — {ASEGURADORA}" con lo que sí se cargó (nunca una tabla vacía) — el párrafo genérico de coberturas se queda igual, esto es un agregado, no un reemplazo.

**Verificación:** cargadas coberturas reales (RC $50.000, AP $10.000, GM $4.000, 7 coberturas booleanas en Sí, "30 días" en Auto sustituto, "100%" en Air-bag, "No otorga" en Licencia caducada) para una opción CONDOR real, confirmado que el formulario las precarga bien al volver a abrirlo, y que el PDF de esa aseguradora trae la sección "DETALLE POR COBERTURA" con los 13 valores cargados (los 5 sin cargar no aparecen). Confirmado además que otra aseguradora sin ninguna cobertura cargada sigue el PDF sin esa sección, sin tabla vacía. `npm run typecheck`/`lint`/`test`/`build` limpios.

## 32. Carátula en PDF para Salud (última pieza de la lista de 12)

Equivalente de Salud a la carátula de Autos (§22/§29/§30) — con una diferencia real importante: **`CARATULA AM` está completamente vacía en el Excel** (0 celdas con contenido en todo el rango `A1:A1`, confirmado abriendo el libro real — solo la imagen flotante de portada, sin una sola fórmula de saludo/coberturas/aclaratorio que extraer de ahí, a diferencia de `CARATULA` de Autos que sí tenía texto real celda por celda). El saludo/aclaratorio de esta carta están redactados de nuevo, con el mismo tono y estructura que la carta real de Autos — no es una extracción, y el código lo dice explícito en el comentario del archivo para que quede claro cuál es cuál. Los números (prima neta, OTROS CARGOS, 0.5% campesino, total) sí son reales — la corrección del §31 se hizo primero, específicamente para que esta carátula no mostrara un total incompleto.

**Lo que se construyó:**

- `domains/health/services/caratula-am.service.ts`: equivalente a `caratula.service.ts` — sin selección, la aseguradora/plan más barato ya `COTIZADO`; con `quoteOptionIds`, arma la carátula con esas opciones elegidas a mano (mismo contrato que Autos). Trae también los miembros del grupo (titular + dependientes, edad/sexo) para la sección "GRUPO ASEGURADO".
- `domains/health/pdf/CaratulaAMDocument.tsx`: página de portada con `portada-salud.jpg` (extraída del `.xlsm` en la pasada anterior, ya estaba lista en `pdf/assets/`) a tamaño custom (560×792pt, aspect ratio real de la imagen, 1710×2419px a 220dpi) con nombre del cliente y vigencia proyectada superpuestos — misma técnica que Autos, coordenadas distintas porque esta portada no tiene una franja vacía tan clara (son 3 doctores llenando casi todo el alto de la imagen, no una calle vacía como en la de Autos); ajustadas mirando el render real hasta que no se superpusieran con los íconos sociales. Página(s) de oferta con saludo, grupo asegurado, desglose real de prima (neta/otros cargos/campesino/total), formas de pago (6/9/12 meses sin interés, mismo cálculo que Autos) y aclaratorio.
- `/api/quotes/[quoteId]/caratula-am` — mismo contrato que `/caratula` de Autos (`?quoteOptionId=` repetible).
- Link "Descargar carátula" agregado al comparador de Salud, junto a "Emitir póliza".

**Explícitamente fuera de esta pasada** (para no inflar el alcance): la grilla real de coberturas/copagos/sublímites/carencias de `OFERTA AM` (mucho más grande que la de Autos — más de 100 columnas de plan) no se replicó como UI de captura manual — sería un esfuerzo paralelo al de §30, del mismo tamaño o más grande, y no se pidió explícitamente. El matiz de texto de renovación (§29, real para Autos) tampoco se replicó acá — no hay un G12-equivalente real para Salud que extraer, e inventar un párrafo de renovación sin fuente real no encajaba con el criterio del resto del proyecto.

**Verificación:** cotización real de un grupo (titular 35 años femenino + dependiente 8 años masculino, Sierra) corrida contra las 7 aseguradoras automáticas, descargada la carátula por HTTP con sesión real — confirmado que la portada se ve completa y legible (nombre y vigencia sin superponerse a ningún elemento), que la página de oferta trae el desglose real (CONFIAMED, prima neta $105,36 + $0 cargo + $0,53 campesino = $105,89, cuadra exacto), y que el documento entra en 2 páginas sin desborde. `npm run typecheck`/`lint`/`test`/`build` limpios.

**Con esto se completan las 12 observaciones originales del usuario.**

## 33. Carátula real: tabla ancha comparativa (Autos) + grilla completa y descuentos (Salud)

El usuario compartió dos PDFs reales que Delta manda hoy a sus clientes (`COTIZACION 30K+50 HUMANA.pdf`, `SRA ROBLES ENRIQUEZ KARLA...pdf`) y confirmó que **los genera la macro del Excel base** (`IMPRIMIR_OFERTA_VH`/`IMPRIMIR_OFERTA_AM`, que imprime directo `OFERTA`/`OFERTA AM`), no `CARATULA`/`CARATULA AM` que se usó como base en §22/§32. Esto reveló 3 brechas grandes contra lo ya construido:

1. **Autos** es una tabla ancha con N aseguradoras como columnas (18 coberturas + 2 deducibles + tasa + impuestos + formas de pago), no una página por aseguradora.
2. **Salud** trae la grilla completa de sublímites/copago/carencia (~25 filas: coberturas, maternidad, terapias, períodos de carencia) por plan — la grilla real de `OFERTA AM` que §32 dejó explícitamente fuera de alcance.
3. **Salud** trae 3 filas de precio con descuento (`TOTAL SIN DESCUENTO`/`CON DESCUENTO ESPECIAL`/`CON DESCUENTO DE CONTADO`) que no existían en el sistema.

**Autos — 2 coberturas nuevas** (`DEDUCIBLE_PARCIAL`/`DEDUCIBLE_TOTAL`, TEXT) completan las 20 filas reales de `OFERTA`. `CaratulaDocument.tsx`: cuando hay >1 oferta, reemplaza las N páginas por 1 carta genérica + 1 página apaisada con las aseguradoras como columnas — coberturas principales fijas ("Sí otorga", reales del Excel), el resto vía `quote_option_coverages` (§30) ya existente, `ratePercentApplied` agregado a `CaratulaOffer`.

**Salud — mecanismo de descuento verificado celda por celda** (`OFERTA AM` + `BASES ASEGURADORAS AM`): `TOTAL SIN DESCUENTO` = `PRIMA TOTAL / 12` (confirmado exacto: $3.652,19/12 = $304,35). El descuento especial/de contado depende de la aseguradora y a veces de la línea de plan y del tamaño del grupo:

| Aseguradora / línea | Descuento especial | Descuento contado |
|---|---|---|
| BMI (SIGMA*/INNOVA*/GMM*) | 5% fijo | 9.09% fijo |
| SALUD genérico (STAR*/SKY*/PRO 150*/PRO 500*) | por # miembros: 1→0%,2→3%,3→5%,4+→7% (solo si >1) | N/A |
| SALUDSA (UNICO*/ESENCIAL*/PRACTICO*/IDEAL*/ELITE*/PRIVILEGIO*) | por # miembros: siempre 0% | N/A |
| CONFIAMED | N/A siempre | N/A |
| HUMANA — 4 líneas (PRACTIHUMANA 15/30/50K, METROHUMANA) | 4 tablas reales distintas por # miembros | N/A |
| PRO, VB, BUPA | N/A siempre | N/A |

Nuevo módulo `domains/health/services/health-discount.calculator.ts` — sin cambios de esquema, se calcula al vuelo con `groupSize = memberRows.length`, igual que `HEALTH_OTROS_CARGOS_CENTS` (§31).

**Salud — grilla de coberturas**: nueva tabla 🌐 `health_plan_coverages` (`insurerId`, `planCode`, `section`, `label`, `displayOrder`, `copago`/`sublimite`/`carencia`, todo texto libre) — valores **fijos por plan**, por eso van como catálogo y no como captura manual repetida (a diferencia de las 18 coberturas de Autos, que sí son negociadas por cotización). Extraída con script Python (celda por celda, `reference-data/salud_oferta_am_coberturas_RAW.csv`, 1919 filas / 77 planes) usando el mapeo real planCode↔columna ya establecido en §31/`health-comparison.service.ts`/los JSON de `healthRateRules` — no una heurística nueva. Detalle del patrón de columnas real, verificado antes de extraer: BMI y Confiamed traen 3 columnas separadas (COPAGO/SUBLÍMITE/CARENCIA); SaludSA/Humana/Salud genérico/Pro/VB traen una sola ("SUB LIMITES"). Los porcentajes de coparticipación se guardan como decimales puros en el Excel (0.8 = 80%) — `CaratulaAMDocument.tsx` los formatea de vuelta a "80%" al mostrar.

`caratula-am.service.ts` extendido: cada oferta trae ahora `coverages` (join por `insurerId`+`planCode`) y los 3 totales de descuento. `CaratulaAMDocument.tsx`: mismo patrón que Autos — comparación (>1 oferta) reemplaza las N páginas por 1 carta genérica + 1 página de grilla apaisada + 1 página de precios/descuentos apaisada; sin comparación (1 oferta), la página existente ahora muestra la grilla real (si el plan la tiene sembrada) en vez del texto genérico de respaldo, más las 3 filas de descuento.

**Verificación:** contra Postgres real — grupo titular 61a + dependiente 41a, 3 ofertas reales (CONFIAMED 30K_RED1_CON_MATERNIDAD, HUMANA METROHUMANA_50, SALUDSA PRACTICO_30K_3D) — coinciden exacto con el PDF real compartido por el usuario en cada valor revisado (deducibles, copagos, sublímites, carencias, y los 3 descuentos: Humana 15%→$27,65, SaludSA 0%→igual a sin descuento, Confiamed N/A). Sesión HTTP real (`dev-login`) confirma el PDF de 5 páginas con el layout correcto. Autos verificado igual: SESA prima neta $834,75 y cuotas $166,97/$111,31/$83,48 exactas contra el PDF real de Karla Robles. `npm run typecheck`/`lint`/`build` limpios.

## 34. Carátula AM: logo real, pie de página y logos de aseguradoras de Salud

El usuario compartió otro PDF real (`COTIZACION 30K+50 HUMANA.pdf`, el mismo que ya motivó §33) señalando 3 diferencias puntuales contra lo que generaba Cotizador Delta Seguros: la carta todavía mostraba "DELTA SEGUROS / Cía. Ltda." como texto en vez del isotipo, ninguna de las 3 páginas de `CaratulaAMDocument.tsx` tenía el pie de página con dirección/teléfono/web (Autos sí lo tiene desde §25/§33), y las tablas apaisadas (grilla de coberturas y comparativa de primas) mostraban el nombre de la aseguradora como texto plano en vez de su logo — a diferencia de la tabla de Autos (`OfertaPage`, §33) que ya usa logos reales por columna.

**Logos de aseguradoras de Salud — de dónde salieron:** a diferencia de Autos (logos reunidos en una sola fila de la hoja `OFERTA`, §22), en `COTIZADOR ACTUALIZADO.xlsm` cada aseguradora de Salud tiene su logo embebido en un lugar distinto — algunas en su propia hoja (`HUMANA`→`image166.png`, `CONFIAMED`→`image167.png`, `BUPA`→`image169.png`, `PRO`→`image179.png`, con el nombre real "Proassis Life" confirmado por el `descr` del floating image; `VB`→`image173.png`, "Vida Buena" — el nombre real detrás del código `VB`), otras solo en la hoja `DATOS AM` (`BMI`→`image171.png`, `SALUDSA`→`image168.png`, recortado para quitarle el badge de "Vitality" que trae pegado al lado). BMI, SALUDSA y SALUD (genérica) **no** tienen logo en su propia hoja — solo iconos de check pequeños (confirmado inspeccionando los anchors de cada `drawingN.xml` por tamaño real en EMU, no una heurística). **SALUD (genérica) no tiene logo en ningún lado del libro** — ningún macro ni hoja la referencia con una imagen, a diferencia de las otras 7 — se deja el mismo respaldo a texto que ya usa Autos para aseguradoras sin logo en `INSURER_LOGO_ASPECT`.

- `domains/health/pdf/assets/insurer-logos/{BMI,HUMANA,CONFIAMED,SALUDSA,BUPA,PRO,VB}.png` — recortados a su bounding box real (sin relleno transparente) con Pillow, mismo criterio de "logo real, no generado" que ya aplica a Autos.
- `CaratulaAMDocument.tsx`: reutiliza el mismo PNG de Delta que Autos (`quoting/pdf/assets/delta-logo-stacked.png`, no se duplicó el archivo) y el mismo patrón `fitLogo()`. `CaratulaAMLetterPage` cambia el texto "DELTA SEGUROS/Cía. Ltda." por el isotipo (arriba a la derecha, como en Autos) y agrega el pie de página fijo (antes solo lo tenía la carta de Autos). `CoverageGridPage`/`PricingTablePage` ganan: logo de Delta arriba a la izquierda, una cabecera de 2 filas por columna (plan en navy arriba, logo de la aseguradora — o el nombre en texto si no hay logo — debajo, en vez de la única fila "Aseguradora — Plan" que había antes) y el mismo pie de página fijo.
- Las 3 filas de descuento (`Total sin descuento`/`con descuento especial`/`con descuento de contado`) pasan de fila blanca normal a fondo ámbar (`#fbc053`, el mismo tono que ya usa la fila de riesgos de Autos) — así se ven en el PDF real, siempre resaltadas sin importar si hay descuento o es "N/A".
- `caratula-am.service.ts`/`CaratulaAMOffer`: se agregó `insurerCode` al tipo y al `return` de `getCaratulaAMData()` — ya se consultaba (`insurers.code`, usado para ordenar por `INSURER_ORDER`) pero no viajaba hasta el PDF; sin esto no había forma de mapear cada oferta a su logo.

**Verificación:** `npm run typecheck`/`lint`/`test` limpios (120 tests). Contra Postgres real — la misma cotización de 6 ofertas que ya existía (`COT-2026-00004`: SALUD/STAR 15 70 2500, SALUDSA/UNICO 7K, CONFIAMED×3 planes, PRO/PLAN 5000, cubre 5 de los 7 logos reales más el caso sin logo) — PDF de 5 páginas descargado por sesión HTTP real: la carta trae el isotipo de Delta y el pie de página; la grilla de coberturas y la comparativa de primas muestran el logo real de cada aseguradora en la cabecera (SaludSA, Confiamed×3, Proassis Life) y el nombre en texto para SALUD, que no tiene logo; las 3 filas de descuento se ven resaltadas en ámbar en ambas páginas apaisadas, incluida la segunda página física cuando la tabla desborda.

## 35. Despliegue a Vercel — Neon y login por correo+clave

A pedido del usuario, arranca el despliegue real (hasta ahora todo corría contra Postgres local). Dos piezas, en el mismo tramo porque la segunda depende de la primera:

**Base de datos — Neon.** `DATABASE_URL` pasó de Postgres local a un proyecto de Neon (string con pooler, `sslmode=require` — sin el pooler, las funciones serverless de Vercel agotan las conexiones de Postgres rápido, cada invocación abre la suya). Se corrieron ahí las 26 migraciones de Drizzle (`db:migrate`) más las 10 políticas RLS de `migrations/rls/*.sql` (esas no las corre `drizzle-kit`, son SQL a mano — hubo que aplicarlas una por una contra la base nueva, no estaban pensadas para repetirse en un entorno distinto). `db:seed` (catálogo seguro para producción: roles, permisos, 21 aseguradoras, 66 marcas/950 modelos, 2526 filas de coberturas de Salud) corrido también ahí. `db:seed:dev` — el que crea la organización Delta + un usuario de prueba — **no** se corrió: su propio comentario dice explícito que no es apto para producción.

*Nota aparte, no relacionada con el despliegue:* `.env.local` tenía dos líneas `DATABASE_URL` (la vieja de local seguía ahí, sin que nadie la borrara al agregar la de Neon) — causaba que `psql` directo se rompiera (tomaba las dos líneas juntas como una sola cadena inválida), aunque `drizzle-kit`/Next sí resolvían bien la de Neon porque `dotenv` se queda con la última ocurrencia de una clave duplicada dentro del mismo archivo. Se dejó una sola línea.

**Login real — correo + clave, sin mandar la clave por correo.** El usuario propuso "una clave que le llegue por correo a cada usuario, con opción de cambiarla" — se armó la versión segura de eso: nunca viaja una clave en texto plano, el correo lleva un link de un solo uso para que cada quien cree la suya (mismo resultado para el usuario, sin el problema de una clave quieta en una bandeja de entrada sin vencer — ver también §9/§14.2 sobre la postura LOPDP del proyecto).

- `db/schema/identity.ts`: `users` gana `passwordHash`, `passwordResetTokenHash`, `passwordResetTokenExpiresAt` — el token real (el que va en el link) nunca se persiste, solo su hash SHA-256 (`password.service.ts`), para que una fuga de la base no alcance para tomar una cuenta sin que además el token haya vencido o ya esté usado. `auth_provider` gana el valor `"credentials"`.
- `domains/identity/services/password.service.ts`: hash de clave con `bcryptjs` (12 rounds), emisión/validación/consumo del token de "crear o recuperar clave" (TTL 24h, un solo token válido a la vez por usuario, se invalida solo al usarlo o al pedir uno nuevo).
- `lib/email.ts`: envío por **Resend**, gated por `RESEND_API_KEY` — mismo criterio no-op que Upstash/EcuadorAPI: sin la clave configurada (todavía no hay cuenta de Resend), el link queda en el log del servidor en vez de romper nada.
- `lib/auth.ts`: provider `Credentials` nuevo (`id: "credentials"`) para el login real — a diferencia de Microsoft/Google, se registra siempre (no depende de credenciales externas). Rate limit 5/min/IP adentro del propio `authorize()` (ARCHITECTURE.md §8.2, antes documentado pero no implementado para ningún provider real).
- `domains/identity/services/user-admin.service.ts`: `userAdminService.create()` pasa de crear la cuenta con `provider: "microsoft"` fijo a `"credentials"`, y además emite el token de "crear clave" — `user.actions.ts` (`createUser`) manda el correo con el link fuera de la transacción (si Resend falla, el usuario igual queda creado).
- Páginas nuevas: `/crear-clave/[token]` (fijar la clave — mismo flujo para invitación y para "olvidé mi clave"), `/recuperar-clave` (pedir el link; siempre el mismo mensaje de éxito exista o no la cuenta, para no dejar enumerar correos), `/cuenta/cambiar-clave` (ya logueado, pide la clave actual). `login/page.tsx` gana el formulario de correo+clave real, junto al de Microsoft (todavía sin credenciales) y al de desarrollo (sigue solo bajo `NODE_ENV=development`).
- `db/bootstrap-admin.ts` (`npm run db:bootstrap-admin "Nombre" correo@...`): crea la organización Delta Seguros + el primer usuario ADMIN con su token de "crear clave" — hacía falta porque `createUser()` exige ya estar logueado como ADMIN (huevo y gallina en un entorno nuevo); los usuarios siguientes se dan de alta desde `/admin/usuarios` una vez que el primero puede entrar.

**Pendiente, explícito:** cuenta de Resend sin crear todavía (el link de "crear clave" no se manda por correo, queda en el log — se le entregó al usuario directo para el primer ADMIN). `APP_URL` (usada para armar los links de los correos) sigue en `http://localhost:3000` — hay que ponerla a la URL real una vez deployado. El plan Hobby de Vercel es para uso no comercial; para un uso real de la empresa corresponde el plan Pro.

**Verificación:** `npm run typecheck`/`lint`/`test` limpios (120 tests). Contra Neon real: el ciclo completo emitir token → `findUserByResetToken` resuelve al usuario correcto → `setPasswordAndConsumeToken` fija el hash y borra el token → `verifyPassword` acepta la clave correcta y rechaza una incorrecta → el token ya usado queda rechazado si se reintenta. Confirmado en el navegador real que `/crear-clave/[token]` y `/login` (con el formulario de correo+clave, el de Microsoft sin credenciales, y "Olvidé mi clave") renderizan sin errores de consola. No se probó el envío real de submit con clave escrita a mano en el navegador — el harness bloqueó esa acción puntual por tratarse de tipear una clave en un formulario (ver mensaje al usuario); se verificó por el camino directo contra el servicio en su lugar, con una clave de prueba descartada al final (la cuenta de ADMIN quedó sin clave puesta y con un token fresco, listo para que el usuario real la cree él mismo).

## 36. Edición completa de cotizaciones ya enviadas

Pedido explícito de Delta (17-nov): "Editar cotización" debe dejar corregir **todo lo que se ve en "Nueva"**, también cuando la cotización ya salió de BORRADOR. Antes había dos caminos: mientras era BORRADOR se podía editar todo, y una vez ENVIADA la UI caía a un formulario angosto de solo cliente (`EditClientOnlyForm` en Autos, `EditHealthClientForm` en Salud) con actions propias (`updateQuoteClientInfo`, `updateHealthQuoteClientInfo`). Se eliminaron esos cuatro archivos y sus schemas (`editClientOnlySchema`, `editHealthClientSchema`); ahora las dos rutas `/cotizar/{autos|salud}/[quoteId]/editar` reutilizan el formulario de alta, precargado:

- **Autos:** `NuevaCotizacionForm` con `editQuote` → vendedor, tipo de póliza, tipo de operación/datos de renovación, cliente y hasta 4 riesgos (se pueden agregar o retirar). `updateAutoQuote` ya no revisa `status`, recalcula Latina/Cóndor si ya había comparativa y regenera opciones al cambiar de modalidad o al agregar riesgos.
- **Salud:** `EditHealthQuoteForm` (espejo de `NuevaCotizacionSaludForm`) → vendedor, cliente, región, titular y hasta 8 dependientes. `updateHealthQuote` tampoco revisa `status` y recalcula la comparativa completa cuando cambian los factores de tarifa. Se agregó la fecha de nacimiento a esa detección: antes, cambiar sola la fecha sin que cambiara la edad derivada no se guardaba.

**Límite explícito:** "todo lo que se ve en Nueva" no incluye la configuración de la oferta. Las primas digitadas a mano y las coberturas de "Configurar oferta" no se tocan; solo se recalculan los motores propios (Latina/Cóndor en Autos, tablas de tarifa en Salud). Tampoco se agregó un link "Editar" directo en "Mis cotizaciones" — se sale desde Comparar/Configurar oferta, donde ya estaba el enlace (ahora rotulado "Editar cotización" en ambos ramos y en cualquier estado).

**Guard de póliza emitida.** Como `status !== "BORRADOR"` ya no es barrera, en Autos un cambio de modalidad podía borrar opciones con póliza (`comparisonService.resetForModalityChange`) y un reprice podía pisar primas emitidas. Se agregó `quoteService.assertEditable(tx, quoteId)`, que se llama al principio de `updateAutoQuote`, antes de cualquier mutación de riesgos/u opciones, y lanza `QuoteDeleteError` si alguna opción del quote ya tiene póliza. El guard viejo de `deleteRisk()` queda como defensa en profundidad para el caso puntual de retirar un vehículo. En Salud, `healthComparisonService.resetForRisk()` sigue siendo el guard: bloquea la recomputación completa si alguna opción tiene póliza; los cambios que no afectan tarifa (por ejemplo, corregir un nombre) siguen permitidos.

**Verificación:** `npm run typecheck`/`lint`/`test` limpios (25 archivos, 145 tests). Los 3 casos nuevos de `quote.service.test.ts` cubren el guard sin base de datos: sin opciones, con opciones sin póliza y con una opción ya emitida. Queda pendiente la prueba visual en navegador con una cotización ENVIADA de cada ramo.

## 37. RSC y deducibles — ajustes del acta de nov-2026

Reunión con Delta (17-nov): ajustar Responsabilidad Civil y deducibles para poder probar ofertas (hoy siguen cotizando en Excel). **Fuente de verdad elegida: el acta, no el Excel del repo.** Se contrastó `COTIZADOR DELTA.xlsm` (hojas `OFERTA`/`DATOS OFERTA` y módulo VBA `Sheet4`) y **no** contiene los valores del acta: Sweaden tiene botones solo hasta 35.000 y 12% VS (`OptionButton26`–`31` y `34`–`36`), y SESA/Equisuiza tiene `OFERTA!K17 = 35000`. El único `80000` del libro está en `OFERTA AM!FH12`, que es cobertura de Salud. Es decir: no había desfase app↔Excel; el acta registra valores nuevos (o un Excel más nuevo que no llegó al repo).

Cambios en `insurer-offer-profiles.ts`:

- **Sweaden:** `options.rc` pasa de 6 a 7 valores (se agrega **50.000**) y `partialDeductibleParts.vs` gana **`* 15% VS, `**. El default sigue siendo 12% VS y la pérdida total sigue con 15/20/25% — el 15% nuevo es una *opción*, no el valor inicial.
- **SESA (nombre visible EQUISUIZA):** RC fija de **80.000** en `rows.RC` y `defaults.rcAmount`. Se mantiene `options: {}` → sin selector, porque el acta la describe como monto fijo y el Excel tampoco tiene botones de RC para esa aseguradora.
- **Forma de configuración:** se mantienen **listas cerradas** (el modelo del Excel), no monto manual. Quedó definido así en esta decisión.

**Override de deducibles en BD.** `insurer_deductible_profiles` tapa al perfil hardcodeado cuando existe fila (y `db:seed:deducibles` la siembra para las 13 aseguradoras). Sin un ajuste, Sweaden seguiría mostrando 10/11/12% aunque el código ya tuviera 15%. Se extendió `seedDeductibleProfiles` con un merge idempotente que agrega el fragmento `vs` faltante **solo** a la fila de SWEADEN existente, sin tocar otros campos, otras aseguradoras ni `updatedBy`. Hay que correr `npm run db:seed:deducibles` en cada entorno donde ya se hubiera ejecutado el seed. Se corrió contra la Neon que usa Vercel (`DATABASE_URL` de `delta-check/.env.local`, ver §35) y la fila de SWEADEN quedó con `["* 10% VS, ", "* 11% VS, ", "* 12% VS, ", "* 15% VS, "]` — verificado con `psql`. Equisuiza no necesita cambio de override: su RC no vive en esa tabla.

**Alcance:** los cambios de perfil afectan **configuraciones nuevas**. Las cotizaciones ya existentes conservan el `rc_amount_cents` guardado en `quote_insurer_settings` — no se reescriben valores emitidos ni se alteran ofertas en curso.

**Verificación:** `npm run typecheck`/`lint`/`test` limpios (27 archivos, 153 tests). `insurer-offer-profiles.test.ts` cubre las 7 RSC de Sweaden, el 15% VS con default 12% y la RC fija de 80.000 sin selector de Equisuiza.

## 38. RC fija — valor vigente también en cotizaciones existentes

Se corrige el **alcance** de §37 para los montos sin selector. El perfil de SESA/EQUISUIZA ya tenía RC fija de 80.000, pero las cotizaciones creadas antes del acta seguían mostrando el 35.000 guardado en `quote_insurer_settings` (verificado en Neon: `COT-2026-00002`…`00013` con `rc_amount_cents = 3500000`). Como "fija" es una propiedad de la aseguradora y no una elección del agente, `getConfiguration()` usa `effectiveRcAmountCents()`: si el perfil no ofrece `options.rc`, el monto mostrado (en "Configurar oferta" y en la hoja/PDF de oferta) sale del perfil, sin reescribir la BD. Con selector se respeta lo guardado, que es una elección real. Cubre a todas las aseguradoras con RC fija, no solo Equisuiza. Sin migración de datos: el histórico sigue intacto y se despliega solo con código.

## 39. Sweaden — 30% en deducible de pérdida total

Faltaba la opción de **30% del VA por robo** en `options.totalLossDeductible` de Sweaden (había 15/20/25%). Se agrega al perfil hardcodeado y al override de BD (`insurer_deductible_profiles`), que manda en producción. El default sigue siendo 25% — es una opción nueva, no un cambio del valor inicial. Se extendió el merge idempotente de `seed-deductible-profiles.ts` (que ya hacía lo mismo con el 15% VS) para incluir `totalLossOptions`, y se corrió `npm run db:seed:deducibles` contra la Neon de Vercel: la fila de SWEADEN quedó con las cuatro opciones, verificada con `psql` y con `getConfiguration()` sobre `COT-2026-00002`. Sin tocar otras aseguradoras ni otros campos del override.

## 40. Equisuiza — reglas de negocio reales de la reunión de revisión (nov/dic-2026) y anti-abuso

Reunión técnica con Equisuiza (Betsa/Pao) probando casos reales contra staging detectó varios gaps, más una preocupación explícita de compliance ("un broker fue sorprendido enriqueciendo/manipulando datos del API y le revocaron el acceso" — los datos que Equisuiza devuelve se reenvían tal cual, nunca mezclados con otra fuente). Cambios:

- **Vehículos pesados/motos bloqueados**: nuevo campo cacheado `vehicles.equisuizaCodTipo` (`cod_tipo` real de `datosVehiculo`) — si no es uno de los 6 códigos de `EQUISUIZA_VEHICLE_TYPE_CODE`, `EquisuizaQuoteAdapter.quote()` corta como `INELIGIBLE` antes de llamar Riesgo/Tasa, sin importar qué tipo de los 6 eligió el agente en el selector (confirmado contra staging: un camión real da `cod_tipo: "84"`, ninguno de los 6 permitidos).
- **Corrección del campo de referencia ±15%**: era `precioventa` (indicación verbal anterior de Danilo); comparando en vivo contra el portal real de Equisuiza (capturas reales, placa `PFI3064`) el MIN/centro/MAX que muestran coincide exacto con `preciopromedio`, no con `precioventa` — se corrigió en `parseVehicleInfoResponse`/`lookupEquisuizaVehicleCatalog` y se cachea (`vehicles.equisuizaPrecioPromedioCents`) para validar sin re-llamar `datosVehiculo`. Aviso en vivo en el formulario (no bloquea el submit) si "Valor comercial" se sale del ±15% de ese valor.
- **"Obtener planes" oculta la columna completa, no solo listas negras**: `quote_insurer_settings.blacklisted` se generalizó a `apiBlocked`/`apiBlockReason` — si Equisuiza no cotiza **todos** los riesgos de la cotización (semáforo, tipo no permitido, lista negra, etc.), se fuerza `included: false` server-side (`saveConfiguration`), igual que antes solo para listas negras.
- **Mensaje de bloqueo por semáforo corregido**: usaba `mensaje` (confirmación genérica de "la llamada se procesó", siempre dice "Proceso exitoso" sin importar el resultado) en vez de `str_retorno` (la explicación real) — bug encontrado al reproducir en vivo un semáforo ROJO real.
- **Reintento ante timeout**: `callEquisuiza` reintenta una vez si el primer intento da timeout (cold start puntual confirmado contra staging en Listas Negras y Tasa comercial), antes de fallar — más barato que subir el timeout al peor caso medido (54.8s) y arriesgar `maxDuration=60`.
- **Carrera Ecuador/ANT vs. Equisuiza**: Ecuador (ANT) rellena Marca/Modelo/Año/Color como preview instantáneo al perder foco "Placa"; Equisuiza siempre manda al final sin importar el orden de respuesta (`usePlateLookup.ts` recibe `skipVehicleFields` para no sobrescribir si Equisuiza ya bloqueó). UX: "Validando con Equisuiza…" mientras resuelve, check animado "Válido para Equisuiza" al confirmar.
- **Anti-abuso**: además del límite por minuto que ya existía (`rateLimit`, 20/min lookups, 10/min "Obtener planes"), se agrega un tope de volumen por día (`equisuiza-daily`, 150/24h) en los 3 puntos que tocan Equisuiza — el patrón de abuso real (scraping) es muchas placas/cédulas distintas en un día, no ráfagas en un minuto.

## 41. Ecuador/ANT ya no pisa Marca/Modelo escritos a mano + "plan B" de ambigüedad en el catálogo de AIG (dic-2026)

Dos bugs encontrados reproduciendo en vivo contra staging el reclamo real de un cliente (Renault Stepway Intens Fase II, Equisuiza funcionando, AIG fallando):

- **Sobre-escritura silenciosa de Ecuador/ANT**: si el agente escribía Marca/Modelo a mano y luego tipeaba/corregía la Placa, el autocompletado de EcuadorAPI (que corre en paralelo a Equisuiza, ver sección 40) sobrescribía esos campos sin aviso en cuanto encontraba esa placa real — el guard `skipVehicleFields` ya existente solo cubría el caso Equisuiza-ya-bloqueó, no éste. `usePlateLookup.ts` ahora rastrea (`lastWritten`) qué fue lo último que el propio hook escribió: solo autocompleta si el campo está vacío o tiene exactamente eso; si el agente ya puso otro dato, deja "Encontrado para esta placa: X — no se aplicó porque ya hay otros datos escritos" con un botón "Usar X de la placa" para aplicarlo a mano. Equisuiza sigue ganando siempre sin preguntar (su dato es la fuente oficial, sin cambios).
- **Plan B de ambigüedad en el catálogo de AIG**: el caso real seguía fallando en vivo porque el catálogo real de AIG terminó trayendo **ambas** variantes (TM y TA) del mismo trim por separado — `resolveAigVehicleCatalog` antes colapsaba ese caso al mismo "no reconoce" que un modelo genuinamente inexistente. Ahora devuelve un resultado con 3 estados (`MATCHED`/`AMBIGUOUS`/`NOT_FOUND`, `AigVehicleCatalogResolution` en `aig.types.ts`): cuando hay 2+ candidatos tras ignorar el token de transmisión, se listan como opciones ("Usar SANDERO DYNAMIQUE AC 16 4P 4X2 TM" / "... TA") para que el agente confirme con un clic cuál aplica (`useAigVehicleLookup.ts`, mismo patrón de "pendiente + botón" que el fix de Ecuador/ANT) — nunca se autoelige entre ellos. Si el agente nunca llega a confirmar y de todos modos se intenta "Obtener planes" sin caché, `AigQuoteAdapter` igual da un mensaje accionable listando los candidatos, en vez del genérico "no reconoce".

## 42. Botón "Reintentar" para aseguradoras bloqueadas por API (dic-2026)

Probando en vivo contra staging el reclamo de un agente sobre Equisuiza (el mensaje de catálogo seguía visible con el checkbox "Mostrar en oferta" ya desmarcado), se confirmó que el diseño de §40 (`apiBlocked`/`apiBlockReason`) era intencional —el mensaje no depende del checkbox, depende de la bandera persistida de un intento anterior— pero tenía un gap real: una vez `apiBlocked: true`, el checkbox queda deshabilitado **para siempre** y el botón "Obtener planes X" desaparece del header de la columna (`effectiveIncluded` se fuerza a `false`), sin ningún camino para reintentar aunque el problema externo se resuelva después (Equisuiza agrega el catálogo de esa placa, AIG reactiva el acceso, etc.) — la única salida era editar la base de datos a mano. `OfferConfigurationForm.tsx`: se agrega un botón "Reintentar" (mismo `ApiFetchButton`, con `label` override) debajo del mensaje de bloqueo permanente; si el reintento logra cotizar todos los riesgos, `apiBlocked` se limpia solo (ya estaba implementado así en `*-quote-sync.service.ts`) y el flujo normal vuelve a aparecer.

## 43. Proxy de IP fija en AWS Lightsail para llamadas salientes a AIG (dic-2026)

AIG respondió al reclamo de 403 explicando que están reforzando seguridad en sus APIs y piden whitelistear la IP de origen de los servidores que consumen su API (Wilber Íñiguez, 29-dic-2026). Vercel (plan Hobby actual del proyecto) no da IP de salida fija; la opción nativa de Vercel ("Advanced Networking" / Static IPs) requiere plan Pro ($20/mes) **más** un add-on de $100/mes/proyecto — confirmado en vivo en el dashboard de Vercel (Settings → Networking) y en la tabla de precios pública. Se investigaron alternativas (QuotaGuard ~$19/mes, Fixie ~$0-9/mes) pero todas con IP **compartida** entre clientes del proveedor, lo cual no da el mismo nivel de garantía frente a un bloqueo por abuso ajeno.

Se optó por la alternativa más barata con IP exclusiva: una instancia mínima de AWS Lightsail (≈ $5/mes) como proxy reverso — `infra/aig-static-ip-proxy/` documenta el montaje completo. Arquitectura: `Vercel (aig-http.ts) → https://<proxy> (IP fija 13.219.121.21) → AIG`; `AIG_BASE_URL` apunta al proxy en vez de directo al middleware de AIG, sin cambiar el resto del código. Nuevo `AIG_PROXY_SECRET` (opcional, en `env.ts`) se manda como header `X-Proxy-Secret` y nginx lo valida antes de reenviar, para que el proxy no quede como relay abierto hacia AIG (nadie más tiene las credenciales reales — esas las sigue mandando la app en cada request — pero sí podría abusar de la cuota o gatillar un bloqueo de AIG por tráfico ajeno).

Probado en vivo vía SSH en el navegador (consola de Lightsail): instancia creada, IP estática `13.219.121.21`, firewall con 80/443/22 abiertos, nginx+certbot instalados, config interina (HTTP, sin TLS — pendiente de DNS para el certificado) escrita y recargada sin errores. Verificación end-to-end: sin el header `X-Proxy-Secret` nginx bloquea con 403 propio (texto plano, sin tocar AIG); con el header correcto, la petición sí llega hasta `middleware-preproduccion.portalaig.com` — confirmado por los headers de CloudFront de la propia infraestructura de AIG en la respuesta — y AIG responde 403 porque esta IP todavía no está whitelisteada de su lado, exactamente lo esperado hasta que activen el acceso. `AIG_PROXY_SECRET` ya cargado en Vercel (Preview/staging y Production). Pendiente: acceso al DNS de `deltaseguros.com.ec` (lo está gestionando David) para el registro `A` del subdominio, correr `certbot --nginx` una vez resuelva, y recién ahí cambiar `AIG_BASE_URL` en Vercel.

**Cierre (29-dic-2026, mismo día):** DNS resuelto (`aig-proxy.deltaseguros.com.ec` → `13.219.121.21`), `certbot --nginx` emitió el certificado real (TLS + redirect HTTP→HTTPS, renovación automática). `AIG_BASE_URL=https://aig-proxy.deltaseguros.com.ec` cargado en Vercel para Preview/staging y Production; **staging redeployado y verificado en vivo**: desde "Configurar oferta" de una cotización real, "Obtener planes AIG" dispara la llamada del servidor de Vercel, visible en el access log de nginx del proxy (`User-Agent: node`, con el query string exacto `r=ws-broker/generar-token-por-correo`), nginx valida el secreto y reenvía a AIG — se confirmó que llega hasta su CloudFront (tamaño de respuesta comprimida idéntico al de una réplica manual con `curl --compressed` al mismo endpoint) y AIG sigue respondiendo 403 porque la IP no está whitelisteada todavía, sin cambios de comportamiento visible para el agente (mismo mensaje de bloqueo que antes) pero ahora corriendo sobre la infraestructura correcta. Production tiene el env var seteado pero **no se forzó el redeploy** (su último deploy real tiene ~25 días; redeployar ahora mismo reconstruiría `main` tal cual está, sin las correcciones que viven en `staging` — se dejó pendiente de confirmación explícita antes de tocar producción). Sigue faltando únicamente que Wilber/AIG activen el whitelist de `13.219.121.21`.

## 44. Mensaje genérico al agente cuando una API de aseguradora falla técnicamente (dic-2026)

Pedido explícito: cuando una API de aseguradora falla por una razón técnica (timeout, red caída, respuesta inesperada) en vez de un motivo de negocio (catálogo no encontrado, lista negra, etc.), el agente debe ver un mensaje genérico tipo "API AIG no responde, intente más tarde." en vez del detalle técnico crudo (ej. "token: AIG respondió 403 en r=ws-broker/generar-token-por-correo"). El detalle real debe seguir disponible en un log.

Investigación previa confirmó que ya existía la base necesaria sin tocar nada: los 3 gateways (AIG, Equisuiza, Generali) ya usan `status: "ERROR"` exclusivamente para fallas técnicas (nunca para rechazos de negocio, que tienen sus propios status: `INELIGIBLE`, `BLACKLISTED`, etc.), y `audit()` (`src/domains/shared/audit.ts`, tabla `auditLogs`) ya guarda el `message` crudo completo sin cambios desde `src/actions/offer.actions.ts`. El único problema era de presentación: ese mismo string crudo también se mostraba tal cual al agente.

Solución: `src/domains/quoting/services/insurer-error-message.ts` (nuevo) — `agentFacingMessage(insurerCode, status, message)` devuelve el genérico solo cuando `status === "ERROR"`; cualquier otro estado de negocio se muestra tal cual, sin cambios. Aplicado en 3 puntos: el toast compartido de "Obtener planes" en `OfferConfigurationForm.tsx` (cubre AIG, que no persiste `apiBlockReason` en BD — su único punto de exposición al agente es ese toast efímero) y el cálculo de `apiBlockReason` en `equisuiza-quote-sync.service.ts`/`generali-quote-sync.service.ts`. No se tocó `resultMessage()` en los 3 sync services: ese string crudo sigue viajando intacto a `audit()`, la genericización pasa solo en el punto de persistencia/presentación.

## 45. Atlántida Seguros — integración de cotización de Autos por API (dic-2026)

Lorena (Atlántida) envió credenciales de ambiente no productivo (`nonprod-api-auto.segurosatlantida.ec`), documentación ("ATLANTIDASG - API RESTful - WSCotización - IDDV4.0.pdf") y colección Postman el 30-dic-2026. El PDF venía con las páginas del apéndice de enums (tipo de cliente, estado civil, género, tipo de vehículo) dañadas/en blanco — se recuperó el archivo con `pikepdf` (reparación del xref roto) pero esas páginas específicas no tenían contenido de texto recuperable, solo las páginas 1-14 (introducción, autenticación, estructura de los 2 endpoints) se pudieron leer.

Gateway nuevo en `src/domains/quoting/gateways/atlantida/`, mismo patrón que Generali (token Bearer + un solo POST de cotización): `POST /oauth2/token` (Cognito, `client_id`+`client_secret`+`grant_type=client_credentials` por body `x-www-form-urlencoded`, confirmado explícitamente en el PDF — no vía header `Authorization: Basic`) y `POST /general-services-hdi/autoQuoteLT` (Bearer del access_token) devuelve un array con una fila por plan cotizado (`BASICO`/`MEDIO`/`FULL`, confirmados por los 2 ejemplos reales del Postman), cada una con su desglose de coberturas. Se pide un solo plan por llamada (`brokerPlanType: [plan]`) para obtener una sola prima comparable con las demás columnas: `FULL` para Todo riesgo, `BASICO` para Solo pérdida total — **sin confirmar con Atlántida**, es la lectura de que BASICO solo trae `Coverage_premium_total_damage/_theft` (sin `_partial_`) mientras MEDIO/FULL sí traen daño/robo parcial, la mejor lectura disponible mientras no se pueda leer el apéndice dañado del PDF. La prima que se guarda es `Net_premium_with_commercial_discount` (neta, comparable con el resto de columnas), no `Total_premium` (ya trae IVA + derechos de emisión + contribuciones sumados).

Alcance de esta primera pasada: solo cédula (único tipo de identificación que confirman los 2 ejemplos) y solo vehículos usados por placa — nuestro esquema (`vehicles.plate` obligatorio) no tiene un campo RAMV para vehículos nuevos sin placa, así que ese caso queda fuera por ahora. `brokerRuc`/`brokerBranch` (RUC y sucursal de Delta ante Atlántida) son fijos, no secretos, mandados tal cual en cada request.

Variables nuevas en `env.ts`/`.env.example`: `ATLANTIDA_BASE_URL`, `ATLANTIDA_TOKEN_URL` (ambas con default al ambiente no productivo), `ATLANTIDA_CLIENT_ID`/`ATLANTIDA_CLIENT_SECRET` (secretos), `ATLANTIDA_BROKER_RUC`/`ATLANTIDA_BROKER_BRANCH` — las 4 ya cargadas en Vercel (Preview/staging). Wiring idéntico al resto: `ATLANTIDA` agregado a `API_QUOTE_CODES` (`offer.service.ts`) y a `API_FETCH_ACTIONS` (`OfferConfigurationForm.tsx`), nueva Server Action `fetchAtlantidaQuote` (`offer.actions.ts`) con su propio rate limit (10/min) y `audit()`. El insurer `ATLANTIDA` ya existía en el catálogo (`db/seed.ts`), así que no hizo falta migración. Tests nuevos en `atlantida-quote.adapter.test.ts` usando el ejemplo real de respuesta del PDF (plan BASICO, `Net_premium_with_commercial_discount: 934.27`) como fixture. Typecheck/lint/test limpios (36 archivos, 252 tests).

Pendiente: confirmar con Atlántida el mapeo de plan↔cobertura y la forma del body de `/oauth2/token` contra una respuesta real del sandbox; probar en staging con el Client ID/Secret reales que llegaron de Lorena.

## 46. KPIs y remuneración variable — Fase 1 (dic-2026)

Diego Viera (gerencia) envió la especificación oficial ("KPIs y remuneración variable, Beta 1.0") para automatizar el cálculo mensual del bono de 4 colaboradores (Richard, Fernando, Jorge, Amy) — transcrita completa en `KPIS-REMUNERACION-VARIABLE.md` (raíz del repo), que es la referencia viva de este feature, no este resumen. "Colaborador" del documento = usuario con rol `AGENTE`; "freelance" = usuario con rol `FREELANCE` (ambos roles ya existían en `src/db/seed.ts`, sin usarse en este flujo todavía).

Había un boceto sin terminar en `feature/desempeno-agentes` (nunca pusheada) con un conflicto real de modelo — su tabla `agentFreelancers` forzaba 1 freelance → 1 agente, pero la especificación real exige muchos a muchos (un freelance puede atender a varios colaboradores a la vez). Se descartó esa rama como base y se construyó directo sobre `staging`.

Esquema nuevo en `src/db/schema/kpi.ts` (8 tablas, todas 🏢 con RLS `tenant_isolation`, migración `0041_polite_lucky_pierre.sql` + `rls/0027_kpi.sql`): `kpiEmployeeConfig` (sueldo fijo + tasa de bono, histórico por rango de fechas), `kpiAgentAssignment` (freelance↔colaborador, muchos a muchos), `kpiPlan`/`kpiIndicator` (indicadores versionados por colaborador, pesos que deben sumar 100), `kpiCycle` (ciclo mensual, día 28 del mes anterior a día 27 del actual, corte único 23:59:59 `America/Guayaquil` — calculado con un offset literal `-05:00` en `kpi-cycle.service.ts` porque Ecuador continental no tiene horario de verano), `kpiManualRating` (nota 1-10 de Diego por indicador, "última versión gana" con contador `revision`, único por ciclo+indicador), `kpiResult` (snapshot inmutable del cálculo, con `sourceSnapshot` jsonb documentando el origen real de la nota), `kpiPayout` (S, F, bono máximo/ganado, snapshot de sueldo/tasa al momento del cálculo — nunca el valor "actual" si el ciclo ya está aprobado).

Motor de cálculo puro en `kpi-calculation.service.ts` (sin acceso a DB, con tests que espejan el ejemplo de verificación del documento: Fernando, sueldo $500, tasa 17%, S=84,5 → F=60% → bono $51): `pointsForIndicator`, `sumPoints`, `bonusFactorPercentForScore` (escala sin interpolar 0/30/60/80/100%), `leadsNoteForValidSales` (J-03 de Jorge), `bonusMaxCents`/`bonusGrossCents` (vía `applyPercent` de `shared/money.ts`).

Permisos nuevos en `seed.ts`: `kpi:configure` (sueldo/tasa/indicadores — dato protegido, solo ADMIN/PLATFORM_ADMIN), `kpi:evaluate` (las notas + aprobar ciclo — ADMIN/PLATFORM_ADMIN/SUPERVISOR), `kpi:read_own` (agregado a `AGENTE`, "Mis resultados"). Decisión pendiente de ejecutar en producción (confirmada con el usuario, no hecha todavía): degradar `info@deltaseguros.com.ec` de `ADMIN` a `SUPERVISOR` para que pierda acceso a sueldos sin perder `quote:*` (lo sigue usando el equipo para probar conexiones con APIs de aseguradoras).

Server Actions en `src/actions/kpi.actions.ts` (Zod → `requirePermission()` → servicio → `audit()` → `revalidatePath`, patrón estándar) y pantallas bajo `/admin/kpi/{configuracion,evaluacion,dashboard}` + `/dashboard/kpi` ("Mis resultados", solo lectura del propio colaborador). En Fase 1, las notas de encuesta (freelance) y de conteo de ventas (Jorge) también se digitan a mano desde la pantalla de Evaluación — la automatización (encuesta por correo con tokens, conteo automático contra el cotizador, exportación real de nómina) queda para una Fase 2 sin planear todavía. El piloto de 3 meses paga bono **simulado**, no real.

Pendiente (housekeeping de producción, scripts que corre el usuario con su propio `DATABASE_URL`, nunca compartido): copiar de forma soft los 4 usuarios `AGENTE` reales + el usuario `info` ya degradado hacia `staging` para poder seguir probando sin tocar producción; cargar a mano la asignación inicial de freelance por colaborador (no existe en ningún lado todavía, ni en producción ni en el boceto descartado) desde la pantalla de Configuración.

## 47. KPIs y remuneración variable — Fase 2: encuesta automática y correos de resultado (dic-2026)

Cierra una parte de lo que Fase 1 (§46) dejó a mano: la nota de encuesta a freelance ya no la digita Diego, se recoge directo de cada freelance por un link de un solo uso enviado por correo, y el resultado aprobado del ciclo se notifica por correo a cada colaborador. Quedan fuera de este plan, por decisión explícita confirmada con el usuario: el conteo automático de ventas de Jorge contra Soft Seguros (sigue manual, la integración real está bloqueada por una decisión de negocio que el documento de Diego no resuelve) y el export de nómina (pendiente de que el contador confirme el tratamiento de aportes/décimos/fondos de reserva).

Esquema nuevo en `src/db/schema/kpi-survey.ts` (4 tablas, migración `0042_famous_exiles.sql` + `rls/0028_kpi_survey.sql`): `kpiSurveyQuestion` 🏢 (preguntas configurables por colaborador, CRUD desde Configuración), `kpiSurveySubstitution` 🏢 (nota sustitutiva de Diego cuando un freelance no responde — nunca se mezcla con una respuesta real), y **sin política RLS** `kpiSurveyInvitation`/`kpiSurveyResponse` — mismo precedente que `users` (no tiene RLS porque la recuperación de clave por token necesita buscar antes de conocer la organización). El límite de seguridad de estas dos tablas es el hash del token, igual que "crear clave". La generación/hash de tokens se promovió de `password.service.ts` a un helper compartido, `src/lib/token.ts` (`generateToken`/`hashToken`).

Motor de cálculo: `kpi-calculation.service.ts` ganó `averageScores`/`consolidateSurveyNote` (promedio por freelance que respondió, luego promedio de esos promedios — §3 del documento), puras y con tests. `kpi-payout.service.ts` las conecta vía `kpiSurveyService.resolveSurveyNote`: cada indicador con `source: "SURVEY"` deja de admitir nota manual (`saveRating` lanza si alguien lo intenta) y se resuelve solo con las respuestas de encuesta o sustituciones del ciclo.

Primer cron del proyecto (`vercel.json`, antes no existía ninguno): `kpi-survey-send` (día 20, 09:00 `America/Guayaquil` = `14:00 UTC` fijo) crea la invitación por freelance y dispara el correo; `kpi-cycle-cutoff` (día 27 23:59:59 Guayaquil = día 28 04:59:59 UTC) avanza a `CORTE_CONGELADO` los ciclos vencidos — mismo botón manual que ya existía, el cron solo automatiza el click. Ambas rutas (`src/app/api/cron/*`) validan `Authorization: Bearer $CRON_SECRET` (`src/lib/cron-auth.ts`) en vez de sesión, porque recorren todas las organizaciones. Falta configurar `CRON_SECRET` en Vercel para que dejen de responder 401.

Encuesta pública en `/encuesta/[token]` (agregado a `PUBLIC_PATHS` en `proxy.ts`, junto con `/api/cron`) — Server Component que resuelve el token vía `db` directo (sin `withOrganization`, el org todavía no se conoce) y, si es válido, entra a `withOrganization` para armar los bloques por colaborador asignado. Las dos Server Actions nuevas (`src/actions/kpi-survey.actions.ts`) están rate-limited por el token crudo para frenar fuerza bruta sobre el link. Dos correos nuevos en `src/lib/email.ts` (`sendKpiSurveyInvitationEmail`, `sendKpiResultEmail`), mismo patrón no-bloqueante que el resto del archivo — si Resend falla solo se loguea, el bono ya aprobado o la invitación ya creada no se revierten.

Pantalla de Evaluación (`/admin/kpi/evaluacion`): el indicador SURVEY ahora se muestra de solo lectura (nota consolidada o "pendiente"), y gana una tabla de invitaciones del ciclo con un botón "Sustituir nota" por freelance sin responder — pide además para qué colaborador, porque un mismo freelance puede atender a varios.
