import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { z } from "zod";
import { getServerEnv } from "@/lib/env";

let sharedPool: Pool | null = null;

/**
 * Database role every app statement runs as. The login role (for example Supabase's owner role)
 * can bypass row-level security; blackstart_app cannot, so tenant isolation is enforced by
 * Postgres itself. Created by db/migrations/007_app_role_governance_and_rate_limits.sql.
 */
export const APP_DB_ROLE = "blackstart_app";

/** Physical connections that have already switched to APP_DB_ROLE for their session. */
const restrictedClients = new WeakSet<PoolClient>();

export class DatabaseRoleMissingError extends Error {
  constructor() {
    super(
      `Database role ${APP_DB_ROLE} is missing or not granted to the login role. ` +
        "Apply the migrations with `npm run db:migrate` before serving requests.",
    );
    this.name = "DatabaseRoleMissingError";
  }
}

/**
 * Return true when a Postgres connection string is configured for server persistence.
 */
export function isDatabaseConfigured(): boolean {
  try {
    const env = getServerEnv();
    return env.DATABASE_URL !== undefined && env.DATABASE_URL.trim().length > 0;
  } catch {
    return false;
  }
}

function shouldUseSsl(connectionString: string): boolean {
  try {
    const hostname = new URL(connectionString).hostname.toLowerCase();
    return hostname !== "localhost" && hostname !== "127.0.0.1" && hostname !== "postgres";
  } catch {
    return false;
  }
}

function getPool(): Pool {
  if (sharedPool !== null) {
    return sharedPool;
  }
  const env = getServerEnv();
  if (env.DATABASE_URL === undefined || env.DATABASE_URL.trim().length === 0) {
    throw new Error("DATABASE_URL is not configured.");
  }
  sharedPool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...(shouldUseSsl(env.DATABASE_URL) ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  return sharedPool;
}

/**
 * Borrow a pooled client that runs as APP_DB_ROLE. Fails closed: if the role cannot be assumed,
 * the connection is discarded and no query runs with the login role's privileges.
 */
async function connectRestricted(): Promise<PoolClient> {
  const client = await getPool().connect();
  if (restrictedClients.has(client)) {
    return client;
  }
  try {
    await client.query(`SET ROLE ${APP_DB_ROLE}`);
  } catch {
    client.release(true);
    throw new DatabaseRoleMissingError();
  }
  restrictedClients.add(client);
  return client;
}

/**
 * Start a transaction that runs as APP_DB_ROLE. `SET LOCAL ROLE` keeps the restriction even
 * behind a transaction-mode pooler, where a session-level `SET ROLE` may not persist.
 * Use this instead of a bare `BEGIN`.
 */
export async function beginTransaction(client: PoolClient): Promise<void> {
  await client.query("BEGIN");
  await client.query(`SET LOCAL ROLE ${APP_DB_ROLE}`);
}

/**
 * Borrow a pooled PostgreSQL client (restricted to APP_DB_ROLE) and ensure clean release.
 */
export async function withDbClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await connectRestricted();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/**
 * Run work in a transaction with no tenant claim, for cross-tenant service tasks such as the
 * shared rate limiter. Row-level security still applies: only SECURITY DEFINER functions granted
 * to APP_DB_ROLE can reach data outside a tenant.
 */
export async function withServiceTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error: unknown) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve primary error
      }
      throw error;
    }
  });
}

/**
 * Run work in a transaction scoped to one tenant: row-level security sees `organizationId` as the
 * JWT organization claim for every statement.
 */
export async function withTenantTransaction<T>(
  organizationId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const validOrgId = OrgIdSchema.parse(organizationId);
  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error: unknown) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve primary error
      }
      throw error;
    }
  });
}

const OrgIdSchema = z.uuid();

/**
 * Execute a strictly parameterized SQL query inside a PostgreSQL RLS transaction
 * scoped to the tenant's JWT organization_id claim and parsed at runtime via Zod 4.6.7.
 */
export async function queryTenantRows<TOutput>(
  organizationId: string,
  sql: string,
  params: ReadonlyArray<string | number | boolean | null>,
  schema: z.ZodType<TOutput>,
): Promise<TOutput[]> {
  const validOrgId = OrgIdSchema.parse(organizationId);
  const client = await connectRestricted();

  try {
    await beginTransaction(client);
    await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ organization_id: validOrgId }),
    ]);
    const result = await client.query<QueryResultRow>(sql, [...params]);
    await client.query("COMMIT");
    return result.rows.map((row) => schema.parse(row));
  } catch (error: unknown) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve primary error
    }
    throw error;
  } finally {
    client.release();
  }
}
