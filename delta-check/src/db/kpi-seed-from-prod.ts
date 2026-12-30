/**
 * Copia *soft* de identidad (nunca contraseñas ni datos de negocio) de los
 * usuarios `AGENTE` + `info@deltaseguros.com.ec` desde producción hacia el
 * entorno donde corra este script (staging, vía `db`/env.DATABASE_URL) —
 * ver KPIS-REMUNERACION-VARIABLE.md, "Decisiones de alcance" punto 1.
 *
 * Solo lee de producción, nunca escribe ahí. Para probar como cualquiera
 * de estos usuarios en staging se usa "Ver como este usuario"
 * (`user:impersonate`), no hace falta su clave real.
 *
 * Uso (la connection string de producción nunca se pega en un archivo,
 * solo inline en la terminal):
 *   PROD_DATABASE_URL="postgres://...prod..." npx tsx src/db/kpi-seed-from-prod.ts
 */
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray } from "drizzle-orm";
import { db } from "./index";
import * as schema from "./schema";
import { organizations } from "./schema/organizations";
import { roles, userRoles, users } from "./schema/identity";

async function main() {
  const prodUrl = process.env.PROD_DATABASE_URL;
  if (!prodUrl) {
    console.error('Falta PROD_DATABASE_URL. Uso: PROD_DATABASE_URL="postgres://...prod..." npx tsx src/db/kpi-seed-from-prod.ts');
    process.exit(1);
  }

  const prodPool = new Pool({ connectionString: prodUrl });
  const prodDb = drizzle(prodPool, { schema });

  try {
    const prodRows = await prodDb
      .select({
        email: users.email,
        fullName: users.fullName,
        branches: users.branches,
        roleCode: roles.code,
      })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(inArray(roles.code, ["AGENTE"]));

    const [infoUser] = await prodDb
      .select({
        email: users.email,
        fullName: users.fullName,
        branches: users.branches,
        roleCode: roles.code,
      })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(users.email, "info@deltaseguros.com.ec"));

    const toCopy = infoUser ? [...prodRows, infoUser] : prodRows;
    if (toCopy.length === 0) {
      console.log("No se encontraron usuarios AGENTE ni info@deltaseguros.com.ec en producción — nada que copiar.");
      return;
    }

    const [org] = await db.select().from(organizations).where(eq(organizations.slug, "delta"));
    if (!org) throw new Error('No existe la organización "delta" en este entorno — corré npm run db:bootstrap-admin primero');

    for (const row of toCopy) {
      const [staffRole] = await db.select().from(roles).where(eq(roles.code, row.roleCode));
      if (!staffRole) {
        console.warn(`Rol ${row.roleCode} no sembrado en este entorno — salto a ${row.email}`);
        continue;
      }

      const [user] = await db
        .insert(users)
        .values({
          organizationId: org.id,
          email: row.email,
          fullName: row.fullName,
          provider: "credentials",
          branches: row.branches,
        })
        .onConflictDoUpdate({
          target: users.email,
          set: { fullName: row.fullName, branches: row.branches, organizationId: org.id },
        })
        .returning();

      await db.delete(userRoles).where(eq(userRoles.userId, user.id));
      await db.insert(userRoles).values({ organizationId: org.id, userId: user.id, roleId: staffRole.id });

      console.log(`${row.email} → ${row.roleCode} (sin clave; usar "Ver como este usuario" para probar)`);
    }

    console.log(`Listo. ${toCopy.length} usuario(s) copiado(s) de producción hacia este entorno.`);
  } finally {
    await prodPool.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
