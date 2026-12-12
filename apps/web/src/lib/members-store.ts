import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import { z } from "zod";
import { hashPassword } from "@/lib/auth";
import {
  DEFAULT_ORG_DISPLAY_NAME,
  formatIsoTimestamp,
  formatNullableIsoTimestamp,
  getInMemoryUserStore,
  toPublicUser,
  type PublicUserRecord,
  type StoredUserRecord,
} from "@/lib/auth-store";
import { beginTransaction, isDatabaseConfigured, withDbClient } from "@/lib/db";
import { DEFAULT_ORGANIZATION_ID } from "@/lib/ph-format";
import { AuthRoleSchema, type AuthRole } from "@/lib/session-token";

export type StorageMode = "postgres" | "memory";
export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";
export type ResetTokenStatus = "valid" | "used" | "expired" | "invalid";

export interface MemberSummary {
  id: string;
  email: string;
  fullName: string;
  role: AuthRole;
  isOrgAdmin: boolean;
  emailVerifiedAt: string | null;
  deactivatedAt: string | null;
  createdAt: string;
}

export interface InvitationSummary {
  id: string;
  email: string;
  role: AuthRole;
  status: InvitationStatus;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

interface StoredInvitationRecord {
  id: string;
  organizationId: string;
  email: string;
  role: AuthRole;
  tokenHash: string;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedUserId: string | null;
  revokedAt: string | null;
}

interface StoredAuthTokenRecord {
  id: string;
  organizationId: string;
  userId: string;
  purpose: "password_reset" | "email_verification";
  tokenHash: string;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
}

const UuidSchema = z.uuid();

const DbMemberRowSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  full_name: z.string(),
  role: AuthRoleSchema,
  is_org_admin: z.boolean().default(false),
  email_verified_at: z.union([z.date(), z.string()]).nullable().optional(),
  deactivated_at: z.union([z.date(), z.string()]).nullable().optional(),
  created_at: z.union([z.date(), z.string()]),
});

const DbInvitationRowSchema = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  email: z.email(),
  role: AuthRoleSchema,
  invited_by: z.uuid().nullable().optional(),
  created_at: z.union([z.date(), z.string()]),
  expires_at: z.union([z.date(), z.string()]),
  accepted_at: z.union([z.date(), z.string()]).nullable().optional(),
  revoked_at: z.union([z.date(), z.string()]).nullable().optional(),
});

const DbAuthTokenRowSchema = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  user_id: z.uuid(),
  purpose: z.enum(["password_reset", "email_verification"]),
  created_at: z.union([z.date(), z.string()]),
  expires_at: z.union([z.date(), z.string()]),
  used_at: z.union([z.date(), z.string()]).nullable().optional(),
});

const DbOrgNameSchema = z.object({
  name: z.string(),
});

const globalForMembers = globalThis as typeof globalThis & {
  __blackstartInvitationStore?: Map<string, StoredInvitationRecord>;
  __blackstartAuthTokenStore?: Map<string, StoredAuthTokenRecord>;
};

export function hashOneTimeToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateOneTimeToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString("base64url");
  return { rawToken, tokenHash: hashOneTimeToken(rawToken) };
}

function getInMemoryInvitationStore(): Map<string, StoredInvitationRecord> {
  if (globalForMembers.__blackstartInvitationStore === undefined) {
    const store = new Map<string, StoredInvitationRecord>();
    const seeded: StoredInvitationRecord[] = [
      {
        id: "4794cb29-5ca8-4984-b9e3-3b6c02715525",
        organizationId: DEFAULT_ORGANIZATION_ID,
        email: "erc@meralco-blackstart.ph",
        role: "ERC Compliance Read-Only",
        tokenHash: hashOneTimeToken("seeded-invite-erc"),
        invitedBy: "8b1e3c44-91a1-4f5b-b0f4-2135a4b10001",
        createdAt: "2026-12-12T01:30:47.560Z",
        expiresAt: "2026-12-19T01:30:47.560Z",
        acceptedAt: "2026-12-12T01:31:17.746Z",
        acceptedUserId: "e6b31676-483c-4aae-8229-b4058bbddec7",
        revokedAt: null,
      },
      {
        id: "fdb90c34-ddaf-496d-9add-f0516a4a5854",
        organizationId: DEFAULT_ORGANIZATION_ID,
        email: "gm@meralco-blackstart.ph",
        role: "EC General Manager",
        tokenHash: hashOneTimeToken("seeded-invite-gm"),
        invitedBy: "8b1e3c44-91a1-4f5b-b0f4-2135a4b10001",
        createdAt: "2026-12-12T01:29:24.030Z",
        expiresAt: "2026-12-19T01:29:24.030Z",
        acceptedAt: "2026-12-12T01:30:15.381Z",
        acceptedUserId: "aea58f7f-e4c6-4cdd-9675-3288cbf62c06",
        revokedAt: null,
      },
      {
        id: "653e363f-3446-4ad5-be2a-fbddf807a39d",
        organizationId: DEFAULT_ORGANIZATION_ID,
        email: "auditor@meralco-blackstart.ph",
        role: "Field Auditor",
        tokenHash: hashOneTimeToken("seeded-invite-auditor"),
        invitedBy: "8b1e3c44-91a1-4f5b-b0f4-2135a4b10001",
        createdAt: "2026-12-12T01:26:02.160Z",
        expiresAt: "2026-12-19T01:26:02.160Z",
        acceptedAt: "2026-12-12T01:28:30.808Z",
        acceptedUserId: "4812342d-303a-4433-9747-64db41c78452",
        revokedAt: null,
      },
    ];
    for (const item of seeded) {
      store.set(item.id, item);
    }
    globalForMembers.__blackstartInvitationStore = store;
  }
  return globalForMembers.__blackstartInvitationStore;
}

function getInMemoryTokenStore(): Map<string, StoredAuthTokenRecord> {
  if (globalForMembers.__blackstartAuthTokenStore === undefined) {
    globalForMembers.__blackstartAuthTokenStore = new Map<string, StoredAuthTokenRecord>();
  }
  return globalForMembers.__blackstartAuthTokenStore;
}

export function computeInvitationStatus(row: {
  acceptedAt: string | null;
  revokedAt: string | null;
  expiresAt: string;
}): InvitationStatus {
  if (row.acceptedAt !== null) {
    return "accepted";
  }
  if (row.revokedAt !== null) {
    return "revoked";
  }
  if (new Date(row.expiresAt).getTime() <= Date.now()) {
    return "expired";
  }
  return "pending";
}

function mapDbMember(raw: QueryResultRow): MemberSummary {
  const row = DbMemberRowSchema.parse(raw);
  return {
    id: row.id,
    email: row.email.toLowerCase(),
    fullName: row.full_name,
    role: row.role,
    isOrgAdmin: row.is_org_admin,
    emailVerifiedAt: formatNullableIsoTimestamp(row.email_verified_at),
    deactivatedAt: formatNullableIsoTimestamp(row.deactivated_at),
    createdAt: formatIsoTimestamp(row.created_at),
  };
}

function mapMemoryMember(user: StoredUserRecord): MemberSummary {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    isOrgAdmin: user.isOrgAdmin,
    emailVerifiedAt: user.emailVerifiedAt,
    deactivatedAt: user.deactivatedAt,
    createdAt: user.createdAt,
  };
}

function mapDbInvitation(raw: QueryResultRow): InvitationSummary {
  const row = DbInvitationRowSchema.parse(raw);
  const createdAt = formatIsoTimestamp(row.created_at);
  const expiresAt = formatIsoTimestamp(row.expires_at);
  const acceptedAt = formatNullableIsoTimestamp(row.accepted_at);
  const revokedAt = formatNullableIsoTimestamp(row.revoked_at);
  return {
    id: row.id,
    email: row.email.toLowerCase(),
    role: row.role,
    status: computeInvitationStatus({ acceptedAt, revokedAt, expiresAt }),
    invitedBy: row.invited_by ?? null,
    createdAt,
    expiresAt,
    acceptedAt,
    revokedAt,
  };
}

function mapMemoryInvitation(record: StoredInvitationRecord): InvitationSummary {
  return {
    id: record.id,
    email: record.email,
    role: record.role,
    status: computeInvitationStatus({
      acceptedAt: record.acceptedAt,
      revokedAt: record.revokedAt,
      expiresAt: record.expiresAt,
    }),
    invitedBy: record.invitedBy,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    acceptedAt: record.acceptedAt,
    revokedAt: record.revokedAt,
  };
}

function maskEmailAddress(email: string): string {
  const parts = email.split("@");
  const local = parts[0] ?? "";
  const domain = parts[1] ?? "";
  if (local.length <= 2) {
    return `${local.slice(0, 1)}***@${domain}`;
  }
  return `${local.slice(0, 1)}***${local.slice(-1)}@${domain}`;
}

function findMemoryUserById(userId: string, organizationId: string): StoredUserRecord | null {
  for (const user of getInMemoryUserStore().values()) {
    if (user.id === userId && user.organizationId === organizationId) {
      return user;
    }
  }
  return null;
}

/**
 * Verify live org-admin status for an active user in PostgreSQL or in-memory store.
 */
export async function isCurrentUserOrgAdmin(
  userId: string,
  organizationId: string,
  fallbackSessionAdmin: boolean,
): Promise<boolean> {
  const validUserId = UuidSchema.parse(userId);
  const validOrgId = UuidSchema.parse(organizationId);

  if (!isDatabaseConfigured()) {
    const found = findMemoryUserById(validUserId, validOrgId);
    if (found === null) {
      return fallbackSessionAdmin;
    }
    return found.isOrgAdmin && found.deactivatedAt === null;
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);
      const result = await client.query<QueryResultRow>(
        `SELECT is_org_admin, deactivated_at
         FROM public.users
         WHERE id = $1 AND organization_id = $2
         LIMIT 1`,
        [validUserId, validOrgId],
      );
      await client.query("COMMIT");

      const first = result.rows[0];
      if (first === undefined) {
        return false;
      }
      const parsed = z
        .object({
          is_org_admin: z.boolean(),
          deactivated_at: z.union([z.date(), z.string()]).nullable().optional(),
        })
        .parse(first);

      return parsed.is_org_admin && (parsed.deactivated_at === null || parsed.deactivated_at === undefined);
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
 * List all members and invitations scoped to the user's organization.
 */
export async function listOrganizationMembersAndInvitations(organizationId: string): Promise<{
  storageMode: StorageMode;
  members: MemberSummary[];
  invitations: InvitationSummary[];
}> {
  const validOrgId = UuidSchema.parse(organizationId);

  if (!isDatabaseConfigured()) {
    const members = Array.from(getInMemoryUserStore().values())
      .filter((entry) => entry.organizationId === validOrgId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(mapMemoryMember);

    const invitations = Array.from(getInMemoryInvitationStore().values())
      .filter((entry) => entry.organizationId === validOrgId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(mapMemoryInvitation);

    return { storageMode: "memory", members, invitations };
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      const membersResult = await client.query<QueryResultRow>(
        `SELECT id, email, full_name, role, is_org_admin, email_verified_at, deactivated_at, created_at
         FROM public.users
         WHERE organization_id = $1
         ORDER BY created_at ASC`,
        [validOrgId],
      );

      const invitationsResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at
         FROM public.organization_invitations
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [validOrgId],
      );

      await client.query("COMMIT");

      return {
        storageMode: "postgres",
        members: membersResult.rows.map(mapDbMember),
        invitations: invitationsResult.rows.map(mapDbInvitation),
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
 * Create a single-use 7-day invitation link for a teammate.
 */
export async function createOrganizationInvitation(input: {
  organizationId: string;
  invitedByUserId: string;
  email: string;
  role: AuthRole;
}): Promise<{ invitation: InvitationSummary; rawToken: string }> {
  const validOrgId = UuidSchema.parse(input.organizationId);
  const validActorId = UuidSchema.parse(input.invitedByUserId);
  const normalizedEmail = input.email.trim().toLowerCase();
  const { rawToken, tokenHash } = generateOneTimeToken();
  const expiresAtIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  if (!isDatabaseConfigured()) {
    const userStore = getInMemoryUserStore();
    const existingUser = userStore.get(normalizedEmail);
    if (existingUser !== undefined && existingUser.organizationId === validOrgId) {
      throw new Error("A member with this email already exists in your organization.");
    }

    const invStore = getInMemoryInvitationStore();
    const nowIso = new Date().toISOString();
    for (const inv of invStore.values()) {
      if (
        inv.organizationId === validOrgId &&
        inv.email === normalizedEmail &&
        inv.acceptedAt === null &&
        inv.revokedAt === null
      ) {
        inv.revokedAt = nowIso;
      }
    }

    const record: StoredInvitationRecord = {
      id: randomUUID(),
      organizationId: validOrgId,
      email: normalizedEmail,
      role: input.role,
      tokenHash,
      invitedBy: validActorId,
      createdAt: nowIso,
      expiresAt: expiresAtIso,
      acceptedAt: null,
      acceptedUserId: null,
      revokedAt: null,
    };
    invStore.set(record.id, record);
    return { invitation: mapMemoryInvitation(record), rawToken };
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      const existingUser = await client.query<QueryResultRow>(
        "SELECT id, organization_id FROM public.users WHERE lower(email) = $1 LIMIT 1",
        [normalizedEmail],
      );
      if (existingUser.rows.length > 0) {
        await client.query("ROLLBACK");
        throw new Error("An account with this corporate email already exists.");
      }

      await client.query(
        `UPDATE public.organization_invitations
         SET revoked_at = now()
         WHERE organization_id = $1
           AND lower(email) = $2
           AND accepted_at IS NULL
           AND revoked_at IS NULL`,
        [validOrgId, normalizedEmail],
      );

      const invId = randomUUID();
      const inserted = await client.query<QueryResultRow>(
        `INSERT INTO public.organization_invitations
           (id, organization_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, organization_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at`,
        [invId, validOrgId, normalizedEmail, input.role, tokenHash, validActorId, expiresAtIso],
      );

      await client.query("COMMIT");

      const first = inserted.rows[0];
      if (first === undefined) {
        throw new Error("Failed to create invitation.");
      }
      return { invitation: mapDbInvitation(first), rawToken };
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
 * Revoke a pending organization invitation.
 */
export async function revokeOrganizationInvitation(input: {
  organizationId: string;
  invitationId: string;
}): Promise<InvitationSummary> {
  const validOrgId = UuidSchema.parse(input.organizationId);
  const validInvId = UuidSchema.parse(input.invitationId);

  if (!isDatabaseConfigured()) {
    const store = getInMemoryInvitationStore();
    const record = store.get(validInvId);
    if (record === undefined || record.organizationId !== validOrgId) {
      throw new Error("Invitation not found.");
    }
    if (record.acceptedAt !== null) {
      throw new Error("Accepted invitations cannot be revoked.");
    }
    if (record.revokedAt === null) {
      record.revokedAt = new Date().toISOString();
    }
    return mapMemoryInvitation(record);
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      const updated = await client.query<QueryResultRow>(
        `UPDATE public.organization_invitations
         SET revoked_at = COALESCE(revoked_at, now())
         WHERE id = $1 AND organization_id = $2 AND accepted_at IS NULL
         RETURNING id, organization_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at`,
        [validInvId, validOrgId],
      );

      if (updated.rows[0] === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Pending invitation not found or already accepted.");
      }

      await client.query("COMMIT");
      return mapDbInvitation(updated.rows[0]);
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
 * Update a teammate's role, org-admin privilege, or deactivation status.
 */
export async function updateOrganizationMember(input: {
  organizationId: string;
  actorUserId: string;
  targetUserId: string;
  role?: AuthRole;
  isOrgAdmin?: boolean;
  deactivated?: boolean;
}): Promise<MemberSummary> {
  const validOrgId = UuidSchema.parse(input.organizationId);
  const validActorId = UuidSchema.parse(input.actorUserId);
  const validTargetId = UuidSchema.parse(input.targetUserId);

  if (validActorId === validTargetId) {
    throw new Error("Another admin must change your access.");
  }

  if (
    input.role === undefined &&
    input.isOrgAdmin === undefined &&
    input.deactivated === undefined
  ) {
    throw new Error("At least one member field must be provided.");
  }

  if (!isDatabaseConfigured()) {
    const found = findMemoryUserById(validTargetId, validOrgId);
    if (found === null) {
      throw new Error("Member not found.");
    }
    if (input.role !== undefined) {
      found.role = input.role;
    }
    if (input.isOrgAdmin !== undefined) {
      found.isOrgAdmin = input.isOrgAdmin;
    }
    if (input.deactivated !== undefined) {
      found.deactivatedAt = input.deactivated ? new Date().toISOString() : null;
    }
    return mapMemoryMember(found);
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      const setClauses: string[] = [];
      const params: Array<string | boolean | null> = [validTargetId, validOrgId];

      if (input.role !== undefined) {
        params.push(input.role);
        setClauses.push(`role = $${params.length}`);
      }
      if (input.isOrgAdmin !== undefined) {
        params.push(input.isOrgAdmin);
        setClauses.push(`is_org_admin = $${params.length}`);
      }
      if (input.deactivated !== undefined) {
        setClauses.push(input.deactivated ? "deactivated_at = now()" : "deactivated_at = NULL");
      }

      const updated = await client.query<QueryResultRow>(
        `UPDATE public.users
         SET ${setClauses.join(", ")}
         WHERE id = $1 AND organization_id = $2
         RETURNING id, email, full_name, role, is_org_admin, email_verified_at, deactivated_at, created_at`,
        params,
      );

      if (updated.rows[0] === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Member not found.");
      }

      await client.query("COMMIT");
      return mapDbMember(updated.rows[0]);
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
 * Issue a 24-hour single-use password reset link for an active organization member.
 */
export async function createPasswordResetToken(input: {
  organizationId: string;
  actorUserId: string;
  targetUserId: string;
}): Promise<{ rawToken: string; expiresAt: string; targetEmail: string }> {
  const validOrgId = UuidSchema.parse(input.organizationId);
  const validActorId = UuidSchema.parse(input.actorUserId);
  const validTargetId = UuidSchema.parse(input.targetUserId);
  const { rawToken, tokenHash } = generateOneTimeToken();
  const expiresAtIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  if (!isDatabaseConfigured()) {
    const target = findMemoryUserById(validTargetId, validOrgId);
    if (target === null) {
      throw new Error("Member not found.");
    }
    if (target.deactivatedAt !== null) {
      throw new Error("Reactivate this member before issuing a password reset link.");
    }

    const tokenStore = getInMemoryTokenStore();
    const nowIso = new Date().toISOString();
    for (const tok of tokenStore.values()) {
      if (
        tok.organizationId === validOrgId &&
        tok.userId === validTargetId &&
        tok.purpose === "password_reset" &&
        tok.usedAt === null
      ) {
        tok.usedAt = nowIso;
      }
    }

    const record: StoredAuthTokenRecord = {
      id: randomUUID(),
      organizationId: validOrgId,
      userId: validTargetId,
      purpose: "password_reset",
      tokenHash,
      createdBy: validActorId,
      createdAt: nowIso,
      expiresAt: expiresAtIso,
      usedAt: null,
    };
    tokenStore.set(record.id, record);
    return { rawToken, expiresAt: expiresAtIso, targetEmail: target.email };
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      const userResult = await client.query<QueryResultRow>(
        `SELECT id, email, deactivated_at
         FROM public.users
         WHERE id = $1 AND organization_id = $2
         LIMIT 1`,
        [validTargetId, validOrgId],
      );

      const firstUser = userResult.rows[0];
      if (firstUser === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Member not found.");
      }

      const target = z
        .object({
          id: z.uuid(),
          email: z.email(),
          deactivated_at: z.union([z.date(), z.string()]).nullable().optional(),
        })
        .parse(firstUser);

      if (target.deactivated_at !== null && target.deactivated_at !== undefined) {
        await client.query("ROLLBACK");
        throw new Error("Reactivate this member before issuing a password reset link.");
      }

      await client.query(
        `UPDATE public.auth_tokens
         SET used_at = now()
         WHERE organization_id = $1 AND user_id = $2 AND purpose = 'password_reset' AND used_at IS NULL`,
        [validOrgId, validTargetId],
      );

      await client.query(
        `INSERT INTO public.auth_tokens
           (id, organization_id, user_id, purpose, token_hash, created_by, expires_at)
         VALUES ($1, $2, $3, 'password_reset', $4, $5, $6)`,
        [randomUUID(), validOrgId, validTargetId, tokenHash, validActorId, expiresAtIso],
      );

      await client.query("COMMIT");
      return { rawToken, expiresAt: expiresAtIso, targetEmail: target.email.toLowerCase() };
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
 * Inspect an invitation token without modifying state.
 */
export async function lookupInvitationByToken(rawToken: string): Promise<{
  invitation: InvitationSummary;
  organizationName: string;
} | null> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 16) {
    return null;
  }
  const tokenHash = hashOneTimeToken(trimmed);

  if (!isDatabaseConfigured()) {
    for (const inv of getInMemoryInvitationStore().values()) {
      if (inv.tokenHash === tokenHash) {
        return {
          invitation: mapMemoryInvitation(inv),
          organizationName: DEFAULT_ORG_DISPLAY_NAME,
        };
      }
    }
    return null;
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");

      const invResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at
         FROM public.organization_invitations
         WHERE token_hash = $1
         LIMIT 1`,
        [tokenHash],
      );

      const first = invResult.rows[0];
      if (first === undefined) {
        await client.query("COMMIT");
        return null;
      }

      const row = DbInvitationRowSchema.parse(first);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: row.organization_id }),
      ]);
      const orgResult = await client.query<QueryResultRow>(
        "SELECT name FROM public.organizations WHERE id = $1 LIMIT 1",
        [row.organization_id],
      );

      await client.query("COMMIT");

      const orgName =
        orgResult.rows[0] !== undefined
          ? DbOrgNameSchema.parse(orgResult.rows[0]).name
          : DEFAULT_ORG_DISPLAY_NAME;

      return {
        invitation: mapDbInvitation(first),
        organizationName: orgName,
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
 * Accept a pending invitation token, provisioning the invited user and marking email verified.
 */
export async function acceptInvitationByToken(input: {
  rawToken: string;
  fullName: string;
  password: string;
}): Promise<PublicUserRecord> {
  const trimmedToken = input.rawToken.trim();
  const trimmedName = input.fullName.trim();
  if (trimmedToken.length < 16) {
    throw new Error("Invalid invitation link.");
  }
  const tokenHash = hashOneTimeToken(trimmedToken);

  if (!isDatabaseConfigured()) {
    const invStore = getInMemoryInvitationStore();
    let matched: StoredInvitationRecord | null = null;
    for (const inv of invStore.values()) {
      if (inv.tokenHash === tokenHash) {
        matched = inv;
        break;
      }
    }
    if (matched === null) {
      throw new Error("Invitation link not found.");
    }
    const status = computeInvitationStatus({
      acceptedAt: matched.acceptedAt,
      revokedAt: matched.revokedAt,
      expiresAt: matched.expiresAt,
    });
    if (status !== "pending") {
      throw new Error(`This invitation is ${status} and can no longer be used.`);
    }

    const userStore = getInMemoryUserStore();
    if (userStore.has(matched.email)) {
      throw new Error("An account with this corporate email already exists.");
    }

    const nowIso = new Date().toISOString();
    const user: StoredUserRecord = {
      id: randomUUID(),
      email: matched.email,
      fullName: trimmedName,
      organizationId: matched.organizationId,
      organizationName: DEFAULT_ORG_DISPLAY_NAME,
      role: matched.role,
      isOrgAdmin: false,
      emailVerifiedAt: nowIso,
      deactivatedAt: null,
      passwordHash: hashPassword(input.password),
      createdAt: nowIso,
    };
    userStore.set(user.email, user);
    matched.acceptedAt = nowIso;
    matched.acceptedUserId = user.id;
    return toPublicUser(user);
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");

      const lookupResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id
         FROM public.organization_invitations
         WHERE token_hash = $1
         LIMIT 1`,
        [tokenHash],
      );
      const lookupRow = lookupResult.rows[0];
      if (lookupRow === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Invitation link not found.");
      }

      const { id: invId, organization_id: orgId } = z
        .object({ id: z.uuid(), organization_id: z.uuid() })
        .parse(lookupRow);

      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: orgId }),
      ]);

      const lockedInvResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at
         FROM public.organization_invitations
         WHERE id = $1 AND organization_id = $2
         FOR UPDATE`,
        [invId, orgId],
      );
      const lockedInvRaw = lockedInvResult.rows[0];
      if (lockedInvRaw === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Invitation link not found.");
      }

      const invSummary = mapDbInvitation(lockedInvRaw);
      if (invSummary.status !== "pending") {
        await client.query("ROLLBACK");
        throw new Error(`This invitation is ${invSummary.status} and can no longer be used.`);
      }

      const existingUser = await client.query<QueryResultRow>(
        "SELECT id FROM public.users WHERE lower(email) = $1 LIMIT 1",
        [invSummary.email],
      );
      if (existingUser.rows.length > 0) {
        await client.query("ROLLBACK");
        throw new Error("An account with this corporate email already exists.");
      }

      const newUserId = randomUUID();
      const passwordHash = hashPassword(input.password);

      const insertedUser = await client.query<QueryResultRow>(
        `INSERT INTO public.users
           (id, organization_id, email, full_name, password_hash, role, is_org_admin, email_verified_at)
         VALUES ($1, $2, $3, $4, $5, $6, false, now())
         RETURNING id, email, full_name, role, is_org_admin, email_verified_at, deactivated_at, created_at`,
        [newUserId, orgId, invSummary.email, trimmedName, passwordHash, invSummary.role],
      );

      await client.query(
        `UPDATE public.organization_invitations
         SET accepted_at = now(), accepted_user_id = $1
         WHERE id = $2 AND organization_id = $3`,
        [newUserId, invId, orgId],
      );

      const orgResult = await client.query<QueryResultRow>(
        "SELECT name FROM public.organizations WHERE id = $1 LIMIT 1",
        [orgId],
      );

      await client.query("COMMIT");

      const firstUserRaw = insertedUser.rows[0];
      if (firstUserRaw === undefined) {
        throw new Error("Unable to provision invited user.");
      }
      const member = mapDbMember(firstUserRaw);
      const orgName =
        orgResult.rows[0] !== undefined
          ? DbOrgNameSchema.parse(orgResult.rows[0]).name
          : DEFAULT_ORG_DISPLAY_NAME;

      return {
        id: member.id,
        email: member.email,
        fullName: member.fullName,
        organizationId: orgId,
        organizationName: orgName,
        role: member.role,
        isOrgAdmin: member.isOrgAdmin,
        emailVerifiedAt: member.emailVerifiedAt,
        deactivatedAt: member.deactivatedAt,
        createdAt: member.createdAt,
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
 * Inspect a password reset token without consuming it.
 */
export async function lookupPasswordResetToken(rawToken: string): Promise<{
  valid: boolean;
  status: ResetTokenStatus;
  maskedEmail: string | null;
  expiresAt: string | null;
}> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 16) {
    return { valid: false, status: "invalid", maskedEmail: null, expiresAt: null };
  }
  const tokenHash = hashOneTimeToken(trimmed);

  if (!isDatabaseConfigured()) {
    let matched: StoredAuthTokenRecord | null = null;
    for (const tok of getInMemoryTokenStore().values()) {
      if (tok.tokenHash === tokenHash && tok.purpose === "password_reset") {
        matched = tok;
        break;
      }
    }
    if (matched === null) {
      return { valid: false, status: "invalid", maskedEmail: null, expiresAt: null };
    }
    const user = findMemoryUserById(matched.userId, matched.organizationId);
    if (user === null || user.deactivatedAt !== null) {
      return { valid: false, status: "invalid", maskedEmail: null, expiresAt: null };
    }
    if (matched.usedAt !== null) {
      return {
        valid: false,
        status: "used",
        maskedEmail: maskEmailAddress(user.email),
        expiresAt: matched.expiresAt,
      };
    }
    if (new Date(matched.expiresAt).getTime() <= Date.now()) {
      return {
        valid: false,
        status: "expired",
        maskedEmail: maskEmailAddress(user.email),
        expiresAt: matched.expiresAt,
      };
    }
    return {
      valid: true,
      status: "valid",
      maskedEmail: maskEmailAddress(user.email),
      expiresAt: matched.expiresAt,
    };
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");

      const tokenResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id, user_id, purpose, created_at, expires_at, used_at
         FROM public.auth_tokens
         WHERE token_hash = $1 AND purpose = 'password_reset'
         LIMIT 1`,
        [tokenHash],
      );
      const firstToken = tokenResult.rows[0];
      if (firstToken === undefined) {
        await client.query("COMMIT");
        return { valid: false, status: "invalid", maskedEmail: null, expiresAt: null };
      }

      const tokenRow = DbAuthTokenRowSchema.parse(firstToken);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: tokenRow.organization_id }),
      ]);

      const userResult = await client.query<QueryResultRow>(
        `SELECT email, deactivated_at
         FROM public.users
         WHERE id = $1 AND organization_id = $2
         LIMIT 1`,
        [tokenRow.user_id, tokenRow.organization_id],
      );

      await client.query("COMMIT");

      const firstUser = userResult.rows[0];
      if (firstUser === undefined) {
        return { valid: false, status: "invalid", maskedEmail: null, expiresAt: null };
      }

      const userRow = z
        .object({
          email: z.email(),
          deactivated_at: z.union([z.date(), z.string()]).nullable().optional(),
        })
        .parse(firstUser);

      if (userRow.deactivated_at !== null && userRow.deactivated_at !== undefined) {
        return { valid: false, status: "invalid", maskedEmail: null, expiresAt: null };
      }

      const expiresAtIso = formatIsoTimestamp(tokenRow.expires_at);
      const usedAtIso = formatNullableIsoTimestamp(tokenRow.used_at);
      const maskedEmail = maskEmailAddress(userRow.email.toLowerCase());

      if (usedAtIso !== null) {
        return { valid: false, status: "used", maskedEmail, expiresAt: expiresAtIso };
      }
      if (new Date(expiresAtIso).getTime() <= Date.now()) {
        return { valid: false, status: "expired", maskedEmail, expiresAt: expiresAtIso };
      }
      return { valid: true, status: "valid", maskedEmail, expiresAt: expiresAtIso };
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
 * Consume a single-use password reset token and update the member's password.
 */
export async function consumePasswordResetToken(input: {
  rawToken: string;
  newPassword: string;
}): Promise<{ organizationId: string; userId: string; email: string }> {
  const trimmed = input.rawToken.trim();
  if (trimmed.length < 16) {
    throw new Error("Invalid password reset link.");
  }
  const tokenHash = hashOneTimeToken(trimmed);

  if (!isDatabaseConfigured()) {
    let matched: StoredAuthTokenRecord | null = null;
    for (const tok of getInMemoryTokenStore().values()) {
      if (tok.tokenHash === tokenHash && tok.purpose === "password_reset") {
        matched = tok;
        break;
      }
    }
    if (matched === null) {
      throw new Error("Password reset link not found.");
    }
    if (matched.usedAt !== null) {
      throw new Error("This password reset link has already been used.");
    }
    if (new Date(matched.expiresAt).getTime() <= Date.now()) {
      throw new Error("This password reset link has expired.");
    }

    const user = findMemoryUserById(matched.userId, matched.organizationId);
    if (user === null || user.deactivatedAt !== null) {
      throw new Error("Member account is unavailable.");
    }

    user.passwordHash = hashPassword(input.newPassword);
    matched.usedAt = new Date().toISOString();
    return { organizationId: user.organizationId, userId: user.id, email: user.email };
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('blackstart.auth_lookup', 'on', true)");

      const lookupResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id
         FROM public.auth_tokens
         WHERE token_hash = $1 AND purpose = 'password_reset'
         LIMIT 1`,
        [tokenHash],
      );
      const lookupRow = lookupResult.rows[0];
      if (lookupRow === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Password reset link not found.");
      }

      const { id: tokenId, organization_id: orgId } = z
        .object({ id: z.uuid(), organization_id: z.uuid() })
        .parse(lookupRow);

      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: orgId }),
      ]);

      const lockedResult = await client.query<QueryResultRow>(
        `SELECT id, organization_id, user_id, purpose, created_at, expires_at, used_at
         FROM public.auth_tokens
         WHERE id = $1 AND organization_id = $2
         FOR UPDATE`,
        [tokenId, orgId],
      );
      const lockedRaw = lockedResult.rows[0];
      if (lockedRaw === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Password reset link not found.");
      }

      const tokenRow = DbAuthTokenRowSchema.parse(lockedRaw);
      const usedAtIso = formatNullableIsoTimestamp(tokenRow.used_at);
      const expiresAtIso = formatIsoTimestamp(tokenRow.expires_at);

      if (usedAtIso !== null) {
        await client.query("ROLLBACK");
        throw new Error("This password reset link has already been used.");
      }
      if (new Date(expiresAtIso).getTime() <= Date.now()) {
        await client.query("ROLLBACK");
        throw new Error("This password reset link has expired.");
      }

      const userResult = await client.query<QueryResultRow>(
        `SELECT email, deactivated_at
         FROM public.users
         WHERE id = $1 AND organization_id = $2
         LIMIT 1`,
        [tokenRow.user_id, orgId],
      );
      const userRaw = userResult.rows[0];
      if (userRaw === undefined) {
        await client.query("ROLLBACK");
        throw new Error("Member account not found.");
      }

      const userRow = z
        .object({
          email: z.email(),
          deactivated_at: z.union([z.date(), z.string()]).nullable().optional(),
        })
        .parse(userRaw);

      if (userRow.deactivated_at !== null && userRow.deactivated_at !== undefined) {
        await client.query("ROLLBACK");
        throw new Error("Member account is deactivated.");
      }

      const newPasswordHash = hashPassword(input.newPassword);
      await client.query(
        `UPDATE public.users
         SET password_hash = $1, password_changed_at = now()
         WHERE id = $2 AND organization_id = $3`,
        [newPasswordHash, tokenRow.user_id, orgId],
      );

      await client.query(
        `UPDATE public.auth_tokens
         SET used_at = now()
         WHERE id = $1 AND organization_id = $2`,
        [tokenId, orgId],
      );

      await client.query("COMMIT");
      return {
        organizationId: orgId,
        userId: tokenRow.user_id,
        email: userRow.email.toLowerCase(),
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
