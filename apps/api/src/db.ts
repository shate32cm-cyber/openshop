import { readFile } from "node:fs/promises";
import "dotenv/config";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as embeddedDrizzle } from "drizzle-orm/pglite";
import { drizzle as pgDrizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import * as schema from "./schema.js";
export const embedded = process.env.DATABASE_URL
  ? null
  : new PGlite(process.env.DATA_DIR || "./data");
export const connection = embedded ? null : postgres(process.env.DATABASE_URL!);
export const db = embedded
  ? embeddedDrizzle(embedded, { schema })
  : pgDrizzle(connection!, { schema });
export async function initialize() {
  // Bootstrap only the embedded development DB. PostgreSQL uses committed Drizzle migrations.
  if (!embedded) return;
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS merchants (id text PRIMARY KEY, name text NOT NULL)`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS products (id text PRIMARY KEY, merchant_id text NOT NULL REFERENCES merchants(id), name text NOT NULL, description text NOT NULL, category text NOT NULL, price integer NOT NULL CHECK(price >= 0), stock integer NOT NULL CHECK(stock >= 0), image text NOT NULL, active boolean NOT NULL DEFAULT true)`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS orders (id text PRIMARY KEY, merchant_id text NOT NULL REFERENCES merchants(id), customer jsonb NOT NULL, items jsonb NOT NULL, total integer NOT NULL, status text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now())`,
  );

  await db.execute(
    sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS jan text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0`,
  );
  await db.execute(sql`CREATE TABLE IF NOT EXISTS product_skus (
    sku text PRIMARY KEY,product_id text NOT NULL REFERENCES products(id),
    label text NOT NULL,jan text NOT NULL DEFAULT '',price integer NOT NULL,
    stock integer NOT NULL,position integer NOT NULL,
    CONSTRAINT sku_label UNIQUE(product_id,label),
    CONSTRAINT sku_values CHECK(price>0 AND stock>=0))`);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS sku_parent ON product_skus(product_id)`,
  );

  // Upgrade embedded databases created before the PostgreSQL port.
  await embedded.exec(
    "CREATE TABLE IF NOT EXISTS app_steps (name text primary key)",
  );
  for (const file of ["0002_operations", "0003_demo_inventory"]) {
    const step = file.slice(0, 4);
    if (
      (await embedded.query("select 1 from app_steps where name=$1", [step]))
        .rows.length
    )
      continue;
    const migration = await readFile(
      new URL("../drizzle/" + file + ".sql", import.meta.url),
      "utf8",
    );
    await embedded.exec(
      "BEGIN;" +
        migration +
        "INSERT INTO app_steps VALUES ('" +
        step +
        "'); COMMIT;",
    );
  }
}
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
