import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/db/schema";

export const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Postgres embebido con las migraciones reales: prueba el SQL de producción sin necesitar Neon. */
export async function createTestDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  const seedUsers = async () => {
    await client.exec(
      `insert into users(id,email,password_hash) values ('${USER_A}','a@example.com','!'),('${USER_B}','b@example.com','!') on conflict do nothing`,
    );
  };
  await seedUsers();
  return {
    db,
    client,
    userId: USER_A,
    otherUserId: USER_B,
    async reset() {
      await client.exec(
        "truncate categories, subcategories, expenses, fx_rates, sync_queue, entity_aliases, budgets, sessions, rate_limits cascade",
      );
      await client.exec("delete from users where id not in ('00000000-0000-0000-0000-000000000000')");
      await seedUsers();
    },
  };
}

/** Base con solo las primeras `count` migraciones: simula un Neon al que no se le aplicaron todas. */
export async function createPartialDb(count: number) {
  const { readFileSync, readdirSync } = await import("node:fs");
  const client = new PGlite();
  const files = readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort().slice(0, count);
  for (const file of files) {
    for (const statement of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint")) await client.exec(statement);
  }
  return Object.assign(drizzle(client, { schema }), { client });
}
