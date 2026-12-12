// Apply db/migrations/*.sql in order, once each, recording them in public.schema_migrations.
//
// Runs before `next build` (see apps/web/package.json) so a deploy never serves code that needs a
// newer schema, for example the blackstart_app role from migration 007. It skips cleanly when no
// database URL is set, so local and Docker image builds without Postgres still work.
//
// Docker's postgres image applies the same files itself on first start
// (docker-entrypoint-initdb.d); this runner is for hosted databases such as Supabase.
//
// Uses DATABASE_URL_UNPOOLED when present (a direct connection is better for DDL), otherwise
// DATABASE_URL. It connects with the login role, not blackstart_app, because migrations create
// roles, tables and policies.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "../../../db/migrations");

// Migrations 001-004 are not idempotent (plain CREATE POLICY). A database that already has the
// schema but no schema_migrations table (created by Docker init or by hand) is treated as having
// applied them. Every migration from 005 on is idempotent, so those are simply run again.
const BASELINE_THROUGH = "004";

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!connectionString) {
  console.log("[db-migrate] No DATABASE_URL set; skipping migrations.");
  process.exit(0);
}

function sslWanted(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return !["localhost", "127.0.0.1", "postgres"].includes(host);
  } catch {
    return false;
  }
}

const client = new pg.Client({
  connectionString,
  connectionTimeoutMillis: 15_000,
  ...(sslWanted(connectionString) ? { ssl: { rejectUnauthorized: false } } : {}),
});

async function main() {
  await client.connect();
  // Serialize concurrent builds (for example preview and production) on one advisory lock.
  await client.query("SELECT pg_advisory_lock(727274)");
  try {
    const hadLedger =
      (await client.query("SELECT to_regclass('public.schema_migrations') AS t")).rows[0].t !== null;
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    // Keep the ledger away from Supabase's Data API roles.
    await client.query(`
      DO $$
      DECLARE api_role text;
      BEGIN
        FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL ON public.schema_migrations FROM %I', api_role);
          END IF;
        END LOOP;
      END $$`);

    const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();

    if (!hadLedger) {
      const hasSchema =
        (await client.query("SELECT to_regclass('public.users') AS t")).rows[0].t !== null;
      if (hasSchema) {
        const baseline = files.filter((f) => f.slice(0, 3) <= BASELINE_THROUGH);
        for (const file of baseline) {
          await client.query(
            "INSERT INTO public.schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING",
            [file],
          );
        }
        console.log(`[db-migrate] existing schema found; recorded ${baseline.length} baseline migrations`);
      }
    }

    const applied = new Set(
      (await client.query("SELECT name FROM public.schema_migrations")).rows.map((r) => r.name),
    );

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      console.log(`[db-migrate] applying ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${error.message}`);
      }
    }
    console.log("[db-migrate] database is up to date");
  } finally {
    await client.query("SELECT pg_advisory_unlock(727274)").catch(() => undefined);
  }
}

main()
  .then(() => client.end())
  .catch(async (error) => {
    console.error(`[db-migrate] ${error.message}`);
    await client.end().catch(() => undefined);
    process.exit(1);
  });
