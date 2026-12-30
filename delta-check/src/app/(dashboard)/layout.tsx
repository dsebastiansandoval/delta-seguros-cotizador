import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppSession, signOut } from "@/lib/auth";
import { AccountMenu } from "@/components/shared/AccountMenu";
import { Breadcrumbs } from "@/components/shared/Breadcrumbs";
import { ImpersonationBanner } from "@/components/shared/ImpersonationBanner";
import { NuevaCotizacionMenu } from "@/components/shared/NuevaCotizacionMenu";
import { SidebarNav, type NavGroup } from "@/components/shared/DashboardNav";
import { getAccess, type AuthorizedSession } from "@/domains/identity/services/rbac.service";

/**
 * Reorganización de navegación (propuesta del usuario): el sidebar pasa a
 * ser el eje principal, el topbar queda solo para utilidades de contexto
 * (breadcrumbs, buscador, perfil) — antes también tenía los mismos links
 * de ramo duplicados del sidebar.
 */
function sidebarGroups(access: AuthorizedSession | null): NavGroup[] {
  const branches = access?.branches ?? new Set();
  // Agente/Freelance no van a tener nunca ninguno de estos tres permisos —
  // mostrarles el grupo entero solo con links en "Pronto" no sirve de
  // nada, mejor que no aparezca (pedido explícito del usuario).
  const canSeeAdmin =
    access?.permissions.has("user:manage") ||
    access?.permissions.has("rate:edit") ||
    access?.permissions.has("quote:read_all") ||
    access?.permissions.has("kpi:configure") ||
    access?.permissions.has("kpi:evaluate");
  return [
  {
    links: [
      { href: "/dashboard", label: "Dashboard" },
      // Solo el propio colaborador evaluado (AGENTE) ve su bono — nunca
      // gerencia desde acá, que tiene su propio dashboard en Administración.
      ...(access?.permissions.has("kpi:read_own") ? [{ href: "/dashboard/kpi", label: "Mis KPIs", activePrefix: "/dashboard/kpi" }] : []),
    ],
  },
  {
    label: "Portafolio",
    links: [
      // "Autos" y "Salud AM" apuntan a su lista ("Mis cotizaciones"), no al
      // formulario de nueva cotización — cada lista trae su propio botón
      // "+ Nueva" adentro. A pedido explícito del usuario (antes "Autos"
      // iba directo al formulario y "Mis cotizaciones" era una entrada
      // aparte).
      // Solo los ramos habilitados para el usuario (users.branches).
      ...(branches.has("AUTOS") ? [{ href: "/cotizar/autos", label: "Autos", activePrefix: "/cotizar/autos" }] : []),
      ...(branches.has("SALUD") ? [{ href: "/cotizar/salud", label: "Salud AM", activePrefix: "/cotizar/salud" }] : []),
      // Del mockup visual original — sin ninguna macro ni hoja propia en el
      // Excel (PRODUCTOS solo tiene VEHICULOS/ASISTENCIA_MEDICA, EXCEL-
      // AUDIT.md), así que va como "Pronto" en vez de fabricar una pantalla sin ramo real que cotizar todavía.
      { href: "#", label: "Vida & Patrimonio", disabled: true },
    ],
  },
  {
    // Cartera y Comisiones quitadas del menú a pedido del usuario — "no le
    // vemos uso de momento". El código y las rutas se quedan intactos
    // (nadie pidió borrarlos), solo no aparecen acá; para volver a
    // mostrarlos alcanza con agregar de vuelta esos dos links.
    label: "Gestión",
    links: [{ href: "/siniestros", label: "Siniestros" }],
  },
  {
    label: "Cumplimiento",
    links: [{ href: "/cumplimiento", label: "Derechos ARCO" }],
  },
  ...(canSeeAdmin
    ? [
        {
          label: "Administración",
          links: [
            // Sin permiso puntual, el link queda deshabilitado en vez de
            // llevar a "Sin acceso" — el grupo entero ya solo aparece para
            // quien tiene al menos uno de los tres permisos de arriba.
            access?.permissions.has("user:manage")
              ? { href: "/admin/usuarios", label: "Usuarios", activePrefix: "/admin/usuarios" }
              : { href: "#", label: "Usuarios", disabled: true },
            ...(access?.permissions.has("rate:edit")
              ? [
                  { href: "/admin/tarifas-salud", label: "Tarifas Salud", activePrefix: "/admin/tarifas-salud" },
                  { href: "/admin/deducibles", label: "Deducibles Autos", activePrefix: "/admin/deducibles" },
                ]
              : []),
            access?.permissions.has("user:manage") || access?.permissions.has("rate:edit")
              ? { href: "/admin/configuracion", label: "Configuración", activePrefix: "/admin/configuracion" }
              : { href: "#", label: "Configuración", disabled: true },
            access?.permissions.has("quote:read_all")
              ? { href: "/back-office", label: "Back-office", activePrefix: "/back-office" }
              : { href: "#", label: "Back-office", disabled: true },
            ...(access?.permissions.has("kpi:configure")
              ? [{ href: "/admin/kpi/configuracion", label: "KPIs — Configuración", activePrefix: "/admin/kpi/configuracion" }]
              : []),
            ...(access?.permissions.has("kpi:evaluate")
              ? [
                  { href: "/admin/kpi/evaluacion", label: "KPIs — Evaluación", activePrefix: "/admin/kpi/evaluacion" },
                  { href: "/admin/kpi/dashboard", label: "KPIs — Dashboard", activePrefix: "/admin/kpi/dashboard" },
                ]
              : []),
          ],
        },
      ]
    : []),
  ];
}

/**
 * Shell de navegación para todas las páginas autenticadas — adaptado de
 * Cotizador-Delta-MVP-visual.html (el diseño original aprobado, a pedido
 * del usuario), con topbar + sidebar en vez del solo-topbar de antes.
 * Reorganizado después a pedido del usuario: el sidebar es el eje
 * principal de navegación (grupo "General" con Resumen, CTA "+ Nueva
 * cotización" arriba), y el topbar queda solo para utilidades de contexto
 * (breadcrumbs, buscador, perfil) — ya no duplica los links de ramo.
 * "Vida & Patrimonio" aparece como "Pronto" (deshabilitado) — no tiene
 * pantalla propia todavía; un link muerto es peor que uno deshabilitado,
 * pero un sidebar que no refleja el mapa real del producto es peor todavía.
 *
 * También hace explícito el guard de sesión (redirect a /login) que antes
 * solo existía implícito en cada Server Action — `proxy.ts` (el middleware
 * renombrado en Next 16) ya cubre esto a nivel global, así que este guard
 * es defensa en profundidad, no el único lugar donde se resuelve.
 */
export default async function DashboardLayout({ children }: LayoutProps<"/">) {
  const session = await getAppSession();
  if (!session) redirect("/login");
  const access = await getAccess();

  return (
    <div className="flex min-h-full flex-1 flex-col">
      {access?.impersonatedBy && (
        <ImpersonationBanner
          adminName={access.impersonatedBy.fullName ?? access.impersonatedBy.email}
          viewingAsName={access.fullName}
        />
      )}
      <header className="sticky top-0 z-20 border-b border-border bg-surface">
        <div className="flex items-center justify-between gap-5 px-7 py-3.5">
          <div className="flex items-center gap-6">
            <Link href="/dashboard" className="flex items-center">
              {/* eslint-disable-next-line @next/next/no-img-element -- logo chico y fijo, no vale la pena next/image acá */}
              <img src="/delta-logo.png" alt="Delta Seguros" className="h-7 w-auto rounded bg-white p-1" />
            </Link>
            <Breadcrumbs />
          </div>

          <div className="flex items-center gap-4">
            {/* Buscador del topbar (mockup visual, ítem 5 del feedback) —
                GET nativo a /buscar, sin JS ni Server Action: alcanza para
                un campo de búsqueda simple. */}
            <form action="/buscar" method="GET" className="hidden w-56 md:block">
              <input
                type="search"
                name="q"
                placeholder="🔍 Buscar cliente o placa…"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            </form>

            <AccountMenu
              email={access?.impersonatedBy ? access.email : session.email}
              fullName={access?.impersonatedBy ? access.fullName : session.fullName}
              signOutAction={async () => {
                "use server";
                await signOut({ redirectTo: "/login" });
              }}
            />
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1320px] flex-1">
        <aside className="hidden w-56 shrink-0 flex-col p-5 md:flex">
          <NuevaCotizacionMenu branches={[...(access?.branches ?? [])]} />
          <SidebarNav groups={sidebarGroups(access)} />
        </aside>

        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
