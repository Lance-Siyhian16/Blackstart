import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import { z } from "zod";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { beginTransaction, isDatabaseConfigured, withDbClient } from "@/lib/db";
import { DEFAULT_ORGANIZATION_ID } from "@/lib/ph-format";
import { AuthRoleSchema, type AuthRole } from "@/lib/session-token";

export interface StoredUserRecord {
  id: string;
  email: string;
  fullName: string;
  organizationId: string;
  organizationName: string;
  role: AuthRole;
  isOrgAdmin: boolean;
  emailVerifiedAt: string | null;
  deactivatedAt: string | null;
  passwordHash: string;
  createdAt: string;
}

export type PublicUserRecord = Omit<StoredUserRecord, "passwordHash">;

export class AccountDeactivatedError extends Error {
  constructor(message = "This account has been deactivated by an organization admin.") {
    super(message);
    this.name = "AccountDeactivatedError";
  }
}

export const DEFAULT_ORG_DISPLAY_NAME = "Manila Electric Company (Portfolio Sponsor)";
const DUMMY_SCRYPT_HASH = "scrypt$00000000000000000000000000000000$00";

const DbUserRowSchema = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  email: z.email(),
  full_name: z.string(),
  password_hash: z.string(),
  role: AuthRoleSchema,
  is_org_admin: z.boolean().default(false),
  email_verified_at: z.union([z.date(), z.string()]).nullable().optional(),
  deactivated_at: z.union([z.date(), z.string()]).nullable().optional(),
  created_at: z.union([z.date(), z.string()]),
});

const DbInsertedUserRowSchema = DbUserRowSchema.omit({ password_hash: true });

const DbOrgRowSchema = z.object({
  name: z.string(),
});

const OrgIdSchema = z.uuid();

const globalForAuthStore = globalThis as typeof globalThis & {
  __blackstartUserStore?: Map<string, StoredUserRecord>;
};

export function getInMemoryUserStore(): Map<string, StoredUserRecord> {
  if (globalForAuthStore.__blackstartUserStore === undefined) {
    const store = new Map<string, StoredUserRecord>();
    const demoPasswordHash = hashPassword("Blackstart!2026");

    const seededUsers: StoredUserRecord[] = [
      {
        id: "8b1e3c44-91a1-4f5b-b0f4-2135a4b10001",
        email: "ceo@meralco-blackstart.ph",
        fullName: "Elena Reyes-Santos",
        organizationId: DEFAULT_ORGANIZATION_ID,
        organizationName: DEFAULT_ORG_DISPLAY_NAME,
        role: "CEO Portfolio View",
        isOrgAdmin: true,
        emailVerifiedAt: "2026-12-11T15:05:11.101Z",
        deactivatedAt: null,
        passwordHash: demoPasswordHash,
        createdAt: "2026-12-11T15:05:11.101Z",
      },
      {
        id: "4812342d-303a-4433-9747-64db41c78452",
        email: "auditor@meralco-blackstart.ph",
        fullName: "Marco Villanueva",
        organizationId: DEFAULT_ORGANIZATION_ID,
        organizationName: DEFAULT_ORG_DISPLAY_NAME,
        role: "Field Auditor",
        isOrgAdmin: false,
        emailVerifiedAt: "2026-12-12T01:28:30.808Z",
        deactivatedAt: null,
        passwordHash: demoPasswordHash,
        createdAt: "2026-12-12T01:28:30.405Z",
      },
      {
        id: "aea58f7f-e4c6-4cdd-9675-3288cbf62c06",
        email: "gm@meralco-blackstart.ph",
        fullName: "Ramon Dela Cruz",
        organizationId: DEFAULT_ORGANIZATION_ID,
        organizationName: DEFAULT_ORG_DISPLAY_NAME,
        role: "EC General Manager",
        isOrgAdmin: false,
        emailVerifiedAt: "2026-12-12T01:30:15.381Z",
        deactivatedAt: null,
        passwordHash: demoPasswordHash,
        createdAt: "2026-12-12T01:30:14.989Z",
      },
      {
        id: "e6b31676-483c-4aae-8229-b4058bbddec7",
        email: "erc@meralco-blackstart.ph",
        fullName: "Atty. Clarissa Mendoza",
        organizationId: DEFAULT_ORGANIZATION_ID,
        organizationName: DEFAULT_ORG_DISPLAY_NAME,
        role: "ERC Compliance Read-Only",
        isOrgAdmin: false,
        emailVerifiedAt: "2026-12-12T01:31:17.746Z",
        deactivatedAt: null,
        passwordHash: demoPasswordHash,
        createdAt: "2026-12-12T01:31:17.348Z",
      },
    ];

    for (const entry of seededUsers) {
      store.set(entry.email, entry);
    }
    globalForAuthStore.__blackstartUserStore = store;
  }
  return globalForAuthStore.__blackstartUserStore;
}

export function toPublicUser(user: StoredUserRecord): PublicUserRecord {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    organizationId: user.organizationId,
    organizationName: user.organizationName,
    role: user.role,
    isOrgAdmin: user.isOrgAdmin,
    emailVerifiedAt: user.emailVerifiedAt,
    deactivatedAt: user.deactivatedAt,
    createdAt: user.createdAt,
  };
}

export function formatIsoTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function formatNullableIsoTimestamp(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return formatIsoTimestamp(value);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

/**
 * Register a new operator account in PostgreSQL (when DATABASE_URL is set)
 * or in the Stage 1 in-memory store.
 */
export async function createUserAccount(input: {
  email: string;
  fullName: string;
  organizationName: string;
  role: AuthRole;
  password: string;
}): Promise<PublicUserRecord> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const trimmedFullName = input.fullName.trim();
  const trimmedOrgName = input.organizationName.trim();

  if (!isDatabaseConfigured()) {
    const store = getInMemoryUserStore();
    if (store.has(normalizedEmail)) {
      throw new Error("An account with this corporate email already exists.");
    }

    const record: StoredUserRecord = {
      id: randomUUID(),
      email: normalizedEmail,
      fullName: trimmedFullName,
      organizationId: DEFAULT_ORGANIZATION_ID,
      organizationName: trimmedOrgName,
      role: input.role,
      isOrgAdmin: false,
      emailVerifiedAt: null,
      deactivatedAt: null,
      passwordHash: hashPassword(input.password),
      createdAt: new Date().toISOString(),
    };

    store.set(normalizedEmail, record);
    return toPublicUser(record);
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");

      const existing = await client.query<QueryResultRow>(
        "SELECT id FROM public.users WHERE lower(email) = $1 LIMIT 1",
        [normalizedEmail],
      );
      if (existing.rows.length > 0) {
        await client.query("ROLLBACK");
        throw new Error("An account with this corporate email already exists.");
      }

      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: DEFAULT_ORGANIZATION_ID }),
      ]);

      const userId = randomUUID();
      const passwordHash = hashPassword(input.password);
      const inserted = await client.query<QueryResultRow>(
        `INSERT INTO public.users (id, organization_id, email, full_name, password_hash, role, is_org_admin)
         VALUES ($1, $2, $3, $4, $5, $6, false)
         RETURNING id, organization_id, email, full_name, role, is_org_admin, email_verified_at, deactivated_at, created_at`,
        [userId, DEFAULT_ORGANIZATION_ID, normalizedEmail, trimmedFullName, passwordHash, input.role],
      );

      await client.query("COMMIT");

      const firstRow = inserted.rows[0];
      if (firstRow === undefined) {
        throw new Error("Unable to register account.");
      }
      const row = DbInsertedUserRowSchema.parse(firstRow);

      return {
        id: row.id,
        email: row.email.toLowerCase(),
        fullName: row.full_name,
        organizationId: row.organization_id,
        organizationName: trimmedOrgName,
        role: row.role,
        isOrgAdmin: row.is_org_admin,
        emailVerifiedAt: formatNullableIsoTimestamp(row.email_verified_at),
        deactivatedAt: formatNullableIsoTimestamp(row.deactivated_at),
        createdAt: formatIsoTimestamp(row.created_at),
      };
    } catch (error: unknown) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve primary error
      }
      if (isUniqueViolation(error)) {
        throw new Error("An account with this corporate email already exists.");
      }
      throw error;
    }
  });
}

/**
 * Verify corporate email + password against PostgreSQL (when DATABASE_URL is set)
 * or the Stage 1 in-memory store.
 */
export async function authenticateUser(
  email: string,
  password: string,
): Promise<PublicUserRecord | null> {
  const normalizedEmail = email.trim().toLowerCase();

  if (!isDatabaseConfigured()) {
    const store = getInMemoryUserStore();
    const found = store.get(normalizedEmail);
    if (found === undefined) {
      verifyPassword(password, DUMMY_SCRYPT_HASH);
      return null;
    }
    if (!verifyPassword(password, found.passwordHash)) {
      return null;
    }
    if (found.deactivatedAt !== null) {
      throw new AccountDeactivatedError("This account has been deactivated by an organization admin.");
    }
    return toPublicUser(found);
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");

      const userResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id, email, full_name, password_hash, role,
                is_org_admin, email_verified_at, deactivated_at, created_at
         FROM public.users
         WHERE lower(email) = $1
         LIMIT 1`,
        [normalizedEmail],
      );

      const firstUserRow = userResult.rows[0];
      if (firstUserRow === undefined) {
        await client.query("COMMIT");
        verifyPassword(password, DUMMY_SCRYPT_HASH);
        return null;
      }

      const row = DbUserRowSchema.parse(firstUserRow);

      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: row.organization_id }),
      ]);
      const orgResult = await client.query<QueryResultRow>(
        "SELECT name FROM public.organizations WHERE id = $1 LIMIT 1",
        [row.organization_id],
      );

      await client.query("COMMIT");

      if (!verifyPassword(password, row.password_hash)) {
        return null;
      }

      const deactivatedAt = formatNullableIsoTimestamp(row.deactivated_at);
      if (deactivatedAt !== null) {
        throw new AccountDeactivatedError(
          "This account has been deactivated by an organization admin.",
        );
      }

      const firstOrgRow = orgResult.rows[0];
      const organizationName =
        firstOrgRow !== undefined ? DbOrgRowSchema.parse(firstOrgRow).name : DEFAULT_ORG_DISPLAY_NAME;

      return {
        id: row.id,
        email: row.email.toLowerCase(),
        fullName: row.full_name,
        organizationId: row.organization_id,
        organizationName,
        role: row.role,
        isOrgAdmin: row.is_org_admin,
        emailVerifiedAt: formatNullableIsoTimestamp(row.email_verified_at),
        deactivatedAt,
        createdAt: formatIsoTimestamp(row.created_at),
      };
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
 * Best-effort persistence of authentication audit events into public.security_audit_logs.
 */
export async function recordSecurityAuditEvent(input: {
  organizationId: string;
  actorUserId: string | null;
  eventType: string;
  ipAddress: string;
}): Promise<void> {
  if (!isDatabaseConfigured()) {
    return;
  }

  try {
    const validOrgId = OrgIdSchema.parse(input.organizationId);
    await withDbClient(async (client) => {
      try {
        await beginTransaction(client);
        await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ organization_id: validOrgId }),
        ]);
        await client.query(
          `INSERT INTO public.security_audit_logs (organization_id, actor_user_id, event_type, ip_address)
           VALUES ($1, $2, $3, $4)`,
          [validOrgId, input.actorUserId, input.eventType, input.ipAddress],
        );
        await client.query("COMMIT");
      } catch (error: unknown) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve primary error
        }
        throw error;
      }
    });
  } catch (error: unknown) {
    console.error("Security audit log error:", error);
  }
}
