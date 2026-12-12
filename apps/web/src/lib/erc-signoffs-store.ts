import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import { z } from "zod";
import { beginTransaction, isDatabaseConfigured, withDbClient } from "@/lib/db";
import type { SignatorySlot } from "@/lib/erc-report";

/**
 * Append-only persistence store for ERC System Loss Segregation executive sign-offs.
 * Matches public.erc_report_signoffs and its RLS policies in PostgreSQL/Supabase when
 * DATABASE_URL is configured, and falls back to an isolated in-memory store otherwise.
 */

export interface SignoffRecord {
  id: string;
  reportPeriod: string;
  slot: SignatorySlot;
  signerName: string;
  signerRole: string;
  reportDigest: string;
  signedAt: string;
}

export class DuplicateSignoffError extends Error {
  constructor() {
    super("This line of the report has already been signed for this period.");
    this.name = "DuplicateSignoffError";
  }
}

const OrgIdSchema = z.uuid();
const UserIdSchema = z.uuid();
const ReportPeriodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const SlotSchema = z.enum(["PREPARED", "REVIEWED", "APPROVED", "NOTED"]);

const DbSignoffRowSchema = z.object({
  id: z.string(),
  report_period: z.string(),
  signatory_slot: SlotSchema,
  signer_name: z.string(),
  signer_role: z.string(),
  report_digest: z.string(),
  signed_at: z.coerce.date(),
});

const globalForErcSignoffs = globalThis as typeof globalThis & {
  __blackstartErcSignoffs?: Map<string, SignoffRecord[]>;
};

function getMemorySignoffs(organizationId: string): SignoffRecord[] {
  globalForErcSignoffs.__blackstartErcSignoffs ??= new Map<string, SignoffRecord[]>();
  const existing = globalForErcSignoffs.__blackstartErcSignoffs.get(organizationId);
  if (existing !== undefined) {
    return existing;
  }
  const initial: SignoffRecord[] = [];
  globalForErcSignoffs.__blackstartErcSignoffs.set(organizationId, initial);
  return initial;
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
 * List all append-only executive sign-offs recorded for an organization and period.
 */
export async function listErcSignoffs(
  organizationId: string,
  reportPeriod: string,
): Promise<SignoffRecord[]> {
  const validOrgId = OrgIdSchema.parse(organizationId);
  const validPeriod = ReportPeriodSchema.parse(reportPeriod);

  if (!isDatabaseConfigured()) {
    return getMemorySignoffs(validOrgId)
      .filter((entry) => entry.reportPeriod === validPeriod)
      .map((entry) => ({ ...entry }));
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      const result = await client.query<QueryResultRow>(
        `SELECT id, report_period, signatory_slot, signer_name, signer_role, report_digest, signed_at
         FROM public.erc_report_signoffs
         WHERE organization_id = $1 AND report_period = $2
         ORDER BY signed_at ASC`,
        [validOrgId, validPeriod],
      );

      await client.query("COMMIT");

      return result.rows.map((raw) => {
        const row = DbSignoffRowSchema.parse(raw);
        return {
          id: row.id,
          reportPeriod: row.report_period,
          slot: row.signatory_slot,
          signerName: row.signer_name,
          signerRole: row.signer_role,
          reportDigest: row.report_digest.trim(),
          signedAt: row.signed_at.toISOString(),
        };
      });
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
 * Append a new signatory record for one slot in the current monthly ERC filing period.
 */
export async function createErcSignoff(input: {
  organizationId: string;
  reportPeriod: string;
  slot: SignatorySlot;
  signerUserId: string;
  signerName: string;
  signerRole: string;
  reportDigest: string;
  ipAddress: string;
}): Promise<SignoffRecord> {
  const validOrgId = OrgIdSchema.parse(input.organizationId);
  const validUserId = UserIdSchema.parse(input.signerUserId);
  const validPeriod = ReportPeriodSchema.parse(input.reportPeriod);
  const validSlot = SlotSchema.parse(input.slot);
  const validDigest = DigestSchema.parse(input.reportDigest);
  const trimmedName = input.signerName.trim().slice(0, 160);
  if (trimmedName.length === 0) {
    throw new Error("Signer full name is required.");
  }

  const record: SignoffRecord = {
    id: randomUUID(),
    reportPeriod: validPeriod,
    slot: validSlot,
    signerName: trimmedName,
    signerRole: input.signerRole,
    reportDigest: validDigest,
    signedAt: new Date().toISOString(),
  };

  if (!isDatabaseConfigured()) {
    const tenantRows = getMemorySignoffs(validOrgId);
    if (
      tenantRows.some(
        (entry) => entry.reportPeriod === validPeriod && entry.slot === validSlot,
      )
    ) {
      throw new DuplicateSignoffError();
    }
    tenantRows.push(record);
    return { ...record };
  }

  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);

      await client.query(
        `INSERT INTO public.erc_report_signoffs
           (id, organization_id, report_period, signatory_slot, signer_user_id,
            signer_name, signer_role, report_digest, ip_address, signed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          record.id,
          validOrgId,
          validPeriod,
          validSlot,
          validUserId,
          trimmedName,
          input.signerRole,
          validDigest,
          input.ipAddress,
          record.signedAt,
        ],
      );

      await client.query("COMMIT");
      return record;
    } catch (error: unknown) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve primary error
      }
      if (isUniqueViolation(error)) {
        throw new DuplicateSignoffError();
      }
      throw error;
    }
  });
}
