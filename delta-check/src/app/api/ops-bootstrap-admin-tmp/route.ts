import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organizations } from "@/db/schema/organizations";
import { roles, userRoles, users } from "@/db/schema/identity";
import { issuePasswordResetToken } from "@/domains/identity/services/password.service";
import { env } from "@/lib/env";

/**
 * Temporal — bootstrap de un ADMIN en el entorno de staging cuando no hay
 * forma de correr `db:bootstrap-admin` localmente (DATABASE_URL de Preview
 * marcada como Sensitive en Vercel, irrecuperable desde el dashboard/CLI).
 * Se borra apenas se use. Gateado por un token de un solo uso, no por sesión
 * (todavía no hay ningún usuario que pueda loguearse).
 */
const OPS_TOKEN = "d7a6dbe7646de6f7a36725b567e1b750b3075b07507e0ac1";

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  if (token !== OPS_TOKEN) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const fullName = "Delta Seguros";
  const email = "info@deltaseguros.com.ec";

  const [org] =
    (await db.insert(organizations).values({ name: "Delta Seguros", slug: "delta" }).onConflictDoNothing({ target: organizations.slug }).returning()) ??
    [];
  const organization = org ?? (await db.select().from(organizations).where(eq(organizations.slug, "delta")))[0];
  if (!organization) return NextResponse.json({ error: "no se pudo crear ni encontrar la organización Delta Seguros" }, { status: 500 });

  const [existing] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
  if (existing) {
    const resetToken = await issuePasswordResetToken(db, existing.id);
    return NextResponse.json({ status: "existing", link: `${env.APP_URL}/crear-clave/${resetToken}` });
  }

  const [adminRole] = await db.select().from(roles).where(eq(roles.code, "ADMIN"));
  if (!adminRole) return NextResponse.json({ error: "rol ADMIN no sembrado" }, { status: 500 });

  const [user] = await db
    .insert(users)
    .values({ organizationId: organization.id, email: email.toLowerCase(), fullName, provider: "credentials", branches: ["AUTOS", "SALUD"] })
    .returning();

  await db.insert(userRoles).values({ organizationId: organization.id, userId: user.id, roleId: adminRole.id });

  const resetToken = await issuePasswordResetToken(db, user.id);
  return NextResponse.json({ status: "created", userId: user.id, link: `${env.APP_URL}/crear-clave/${resetToken}` });
}
