import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { disaggregateFeedersFallback, parseHardenedEcCsv } from "@/lib/domain-engines";
import { getServerEnv } from "@/lib/env";
import { MAX_CSV_UPLOAD_BYTES } from "@/lib/ph-format";
import { hashConsumerAccount } from "@/lib/privacy";
import { saveIngestBatch } from "@/lib/persistence";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  FeederAnalysisResponseSchema,
  HashedMeteringRecordSchema,
  FeederTelemetryInputSchema,
  type FeederTelemetryInput,
  type HashedMeteringRecord,
} from "@/lib/schemas";

const JsonFeederBatchSchema = z.object({
  data_confidence_score: z.number().min(0).max(100).default(96.8),
  contracted_target_dsl_pct: z.number().positive().max(30).default(12.5),
  feeders: z.array(FeederTelemetryInputSchema).min(1).max(500),
});

async function callFastApiOrFallback(payload: {
  organization_id: string;
  data_confidence_score: number;
  contracted_target_dsl_pct: number;
  feeders: FeederTelemetryInput[];
  hashed_accounts: HashedMeteringRecord[];
}) {
  const env = getServerEnv();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);

  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (env.BLACKSTART_INTERNAL_API_KEY !== undefined) {
      headers["x-blackstart-internal-key"] = env.BLACKSTART_INTERNAL_API_KEY;
    }

    const response = await fetch(`${env.ANALYTICS_SERVICE_URL}/analyze/feeders`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (response.ok) {
      const json: unknown = await response.json();
      const validated = FeederAnalysisResponseSchema.safeParse(json);
      if (validated.success) {
        return { ...validated.data, engine_source: "fastapi-ml" as const };
      }
    }
  } catch {
    // Deterministic TypeScript disaggregation fallback
  } finally {
    clearTimeout(timeout);
  }

  return disaggregateFeedersFallback(
    payload.organization_id,
    payload.feeders,
    payload.data_confidence_score,
    payload.contracted_target_dsl_pct,
    payload.hashed_accounts.length,
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.reason }, { status: 403 });
  }

  const rate = await consumeRateLimit(`feeders:${session.sub}:${getClientIp(request)}`, 40, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Feeder analysis rate limit exceeded." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  try {
    const contentType = request.headers.get("content-type") ?? "";
    const organizationId = session.organizationId;

    if (contentType.includes("multipart/form-data")) {
      if (session.role === "ERC Compliance Read-Only") {
        return NextResponse.json(
          { error: "Read-only regulator role cannot ingest new EC CSV batches." },
          { status: 403 },
        );
      }

      const formData = await request.formData();
      const file = formData.get("file");

      if (!(file instanceof File)) {
        return NextResponse.json({ error: "CSV file field 'file' is required." }, { status: 400 });
      }
      if (file.size <= 0) {
        return NextResponse.json({ error: "Uploaded CSV file is empty." }, { status: 400 });
      }
      if (file.size > MAX_CSV_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: `CSV exceeds 10 MB cap (${file.size} bytes).` },
          { status: 413 },
        );
      }

      const fileBytes = await file.arrayBuffer();
      const fileDigest = createHash("sha256").update(Buffer.from(fileBytes)).digest("hex");
      const csvText = new TextDecoder("utf-8").decode(fileBytes);
      const parsedCsv = parseHardenedEcCsv(csvText);

      const hashedAccounts: HashedMeteringRecord[] = [];
      const feederMap = new Map<string, FeederTelemetryInput>();

      for (const row of parsedCsv.rows) {
        const accountHash = hashConsumerAccount(row.accountNumber, organizationId);
        const ecCode = row.feederCode.startsWith("SORECO")
          ? "SORECO-II"
          : row.feederCode.startsWith("QUEZELCO")
            ? "QUEZELCO-I"
            : "NEECO-I";
        const ercCapPct = ecCode === "SORECO-II" ? 10.25 : 8.25;
        const costPhp = ecCode === "SORECO-II" ? 7.85 : ecCode === "QUEZELCO-I" ? 7.62 : 7.48;

        hashedAccounts.push({
          account_hash: accountHash,
          feeder_code: row.feederCode,
          billing_period: row.billingPeriod,
          kwh_consumed: row.energyBilledKwh,
          voltage_pu: row.avgVoltagePu,
          power_factor: row.avgPowerFactor,
        });

        feederMap.set(row.feederCode, {
          feeder_code: row.feederCode,
          ec_code: ecCode,
          erc_cap_pct: ercCapPct,
          energy_purchased_kwh: row.energyPurchasedKwh,
          energy_billed_kwh: row.energyBilledKwh,
          avg_voltage_pu: row.avgVoltagePu,
          avg_power_factor: row.avgPowerFactor,
          transformer_load_pct: row.transformerLoadPct,
          blended_cost_php_kwh: costPhp,
        });
      }

      const analysis = await callFastApiOrFallback({
        organization_id: organizationId,
        data_confidence_score: parsedCsv.dataConfidenceScore,
        contracted_target_dsl_pct: 12.5,
        feeders: Array.from(feederMap.values()),
        hashed_accounts: hashedAccounts,
      });

      // Store the batch and its hashed metering rows (RA 10173: hashes only, never raw account numbers).
      // Rows that would break a column constraint (for example a voltage of 0) are analysed but
      // not stored; the response reports how many were skipped.
      const storableRecords = hashedAccounts.filter(
        (record) => HashedMeteringRecordSchema.safeParse(record).success,
      );
      let persisted: Awaited<ReturnType<typeof saveIngestBatch>>;
      try {
        persisted = await saveIngestBatch({
          organizationId,
          filename: file.name,
          byteSize: file.size,
          sanitizedCellCount: parsedCsv.sanitizedCellCount,
          dataConfidenceScore: parsedCsv.dataConfidenceScore,
          sha256Digest: fileDigest,
          records: storableRecords,
        });
      } catch {
        return NextResponse.json(
          { error: "The CSV was analysed but could not be saved. Nothing was stored; please upload it again." },
          { status: 503 },
        );
      }

      const responsePayload = FeederAnalysisResponseSchema.parse({
        persistence: {
          stored: persisted.stored,
          batch_id: persisted.batchId,
          record_count: persisted.recordCount,
          skipped_count: persisted.stored ? hashedAccounts.length - storableRecords.length : 0,
        },
        ...analysis,
        sanitized_cell_count: parsedCsv.sanitizedCellCount,
        hashed_account_previews: hashedAccounts.slice(0, 12).map((h) => h.account_hash.slice(0, 16)),
        mapped_columns: parsedCsv.mappedColumns,
      });

      return NextResponse.json(responsePayload, { status: 200 });
    }

    const rawBody: unknown = await request.json();
    const parsedBatch = JsonFeederBatchSchema.safeParse(rawBody);
    if (!parsedBatch.success) {
      return NextResponse.json(
        { error: "Invalid feeder analysis payload.", issues: parsedBatch.error.issues },
        { status: 400 },
      );
    }

    const result = await callFastApiOrFallback({
      organization_id: organizationId,
      data_confidence_score: parsedBatch.data.data_confidence_score,
      contracted_target_dsl_pct: parsedBatch.data.contracted_target_dsl_pct,
      feeders: parsedBatch.data.feeders,
      hashed_accounts: [],
    });

    return NextResponse.json(FeederAnalysisResponseSchema.parse(result), { status: 200 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Feeder analysis failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
