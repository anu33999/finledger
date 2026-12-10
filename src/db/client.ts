import path from "node:path";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema";

export type DB = PgliteDatabase<typeof schema>;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type Executor = DB | Tx;

const MIGRATIONS = path.join(/*turbopackIgnore: true*/ process.cwd(), "drizzle");

type Holder = { db?: Promise<DB> };
const g = globalThis as unknown as { __finledger?: Holder };
g.__finledger ??= {};

async function connect(): Promise<DB> {
  const url = process.env.DATABASE_URL;
  if (url) {
    // Real PostgreSQL. Migrations are applied explicitly with `npm run db:migrate`.
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pool = new Pool({ connectionString: url, max: 10 });
    return drizzle(pool, { schema }) as unknown as DB;
  }
  const dir = path.resolve(/*turbopackIgnore: true*/ process.env.PGLITE_DIR || "./.data/pglite");
  fs.mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  return db;
}

export function getDb(): Promise<DB> {
  g.__finledger!.db ??= connect();
  return g.__finledger!.db;
}

/** In-memory Postgres used by the automated tests. */
export async function createMemoryDb(): Promise<DB> {
  const client = new PGlite();
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  return db;
}
