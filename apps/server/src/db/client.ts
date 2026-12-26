import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import type { AppConfig } from "../config";
import * as schema from "./schema";

export type AppDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  kind: "pglite" | "postgres";
  db: AppDb;
  schema: typeof schema;
  close(): Promise<void>;
}

export async function createDb(cfg: Pick<AppConfig, "databaseUrl" | "pgliteDir" | "migrationsFolder">): Promise<DbHandle> {
  if (cfg.databaseUrl) {
    const client = postgres(cfg.databaseUrl, { max: 10, onnotice: () => {} });
    const db = drizzlePostgres(client, { schema });
    await migratePostgres(db, { migrationsFolder: cfg.migrationsFolder });
    return {
      kind: "postgres",
      db: db as unknown as AppDb,
      schema,
      async close() {
        await client.end({ timeout: 5 });
      },
    };
  }
  if (cfg.pgliteDir !== ":memory:") mkdirSync(dirname(cfg.pgliteDir), { recursive: true });
  const client = cfg.pgliteDir === ":memory:" ? new PGlite() : new PGlite(cfg.pgliteDir);
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: cfg.migrationsFolder });
  return {
    kind: "pglite",
    db: db as unknown as AppDb,
    schema,
    async close() {
      await client.close();
    },
  };
}

/** In-memory PGlite database for tests and isolated runs. */
export async function createMemoryDb(migrationsFolder: string): Promise<DbHandle> {
  const client = new PGlite();
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder });
  return {
    kind: "pglite",
    db: db as unknown as AppDb,
    schema,
    async close() {
      await client.close();
    },
  };
}
