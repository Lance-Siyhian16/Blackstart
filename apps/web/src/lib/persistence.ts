import { z } from "zod";
import { isDatabaseConfigured, withTenantTransaction } from "@/lib/db";
import type { FieldInspectionPayload, HashedMeteringRecord } from "@/lib/schemas";

/**
 * Tenant-scoped writes for EC CSV ingest batches and offline field inspections.
 * Both run inside a row-level-security transaction for the caller's organization, as the
 * restricted blackstart_app role. Each is a no-op (`stored: false`) when no database is
 * configured, which keeps the in-memory demo mode working.
 */

export interface IngestBatchResult {
  stored: boolean;
  batchId: string | null;
  recordCount: number;
}

const BatchIdRowSchema = z.object({ id: z.string() });

/** Rows per multi-row INSERT. 8 parameters per row keeps each statement well under Postgres' limit. */
const METERING_INSERT_CHUNK = 500;

/**
 * Persist one CSV ingest batch and its hashed (RA 10173) metering records. Raw account numbers
 * never reach this function: callers pass SHA-256 tenant-salted hashes only.
 */
export async function saveIngestBatch(input: {
  organizationId: string;
  filename: string;
  byteSize: number;
  sanitizedCellCount: number;
  dataConfidenceScore: number;
  sha256Digest: string;
  records: HashedMeteringRecord[];
}): Promise<IngestBatchResult> {
  if (!isDatabaseConfigured()) {
    return { stored: false, batchId: null, recordCount: 0 };
  }

  return withTenantTransaction(input.organizationId, async (client) => {
    const batch = await client.query(
      `INSERT INTO public.telemetry_ingest_batches
         (organization_id, filename, byte_size, row_count, sanitized_cell_count, data_confidence_score, sha256_digest)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        input.organizationId,
        input.filename.slice(0, 200),
        input.byteSize,
        input.records.length,
        input.sanitizedCellCount,
        Math.max(0, Math.min(100, input.dataConfidenceScore)),
        input.sha256Digest,
      ],
    );
    const batchId = BatchIdRowSchema.parse(batch.rows[0]).id;

    for (let start = 0; start < input.records.length; start += METERING_INSERT_CHUNK) {
      const chunk = input.records.slice(start, start + METERING_INSERT_CHUNK);
      const values: Array<string | number> = [];
      const tuples = chunk.map((record, index) => {
        const base = index * 8;
        values.push(
          input.organizationId,
          batchId,
          record.account_hash,
          record.feeder_code,
          record.billing_period,
          record.kwh_consumed,
          record.voltage_pu,
          record.power_factor,
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`;
      });
      await client.query(
        `INSERT INTO public.consumer_metering_records
           (organization_id, batch_id, account_hash, feeder_code, billing_period, kwh_consumed, voltage_pu, power_factor)
         VALUES ${tuples.join(", ")}`,
        values,
      );
    }

    return { stored: true, batchId, recordCount: input.records.length };
  });
}

export interface FieldSyncResult {
  stored: boolean;
  insertedCount: number;
}

/**
 * Persist field inspections idempotently: an id that was already synced is ignored, so the
 * offline queue can safely resend after a dropped connection. The organization always comes
 * from the signed session, never from the payload.
 */
export async function saveFieldInspections(
  organizationId: string,
  inspections: FieldInspectionPayload[],
): Promise<FieldSyncResult> {
  if (!isDatabaseConfigured()) {
    return { stored: false, insertedCount: 0 };
  }

  return withTenantTransaction(organizationId, async (client) => {
    let inserted = 0;
    for (const item of inspections) {
      const result = await client.query(
        `INSERT INTO public.field_inspections
           (id, organization_id, feeder_code, pole_tag, anomaly_category, latitude, longitude, notes, captured_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          item.id,
          organizationId,
          item.feeder_code,
          item.pole_tag,
          item.anomaly_category,
          item.latitude,
          item.longitude,
          item.notes,
          item.captured_at,
        ],
      );
      inserted += result.rowCount ?? 0;
    }
    return { stored: true, insertedCount: inserted };
  });
}
