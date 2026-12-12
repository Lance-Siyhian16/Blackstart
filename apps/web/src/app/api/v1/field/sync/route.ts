import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { saveFieldInspections } from "@/lib/persistence";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { FieldInspectionPayloadSchema } from "@/lib/schemas";

const SyncRequestSchema = z.object({
  inspections: z.array(FieldInspectionPayloadSchema).min(1).max(200),
});

export async function POST(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  if (session.role === "ERC Compliance Read-Only") {
    return NextResponse.json(
      { error: "Read-only compliance role cannot submit field inspection mutations." },
      { status: 403 },
    );
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.reason }, { status: 403 });
  }

  const rate = await consumeRateLimit(`field-sync:${session.sub}:${getClientIp(request)}`, 40, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Field sync rate limit exceeded." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  try {
    const rawBody: unknown = await request.json();
    const parsed = SyncRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid field inspection sync payload.", issues: parsed.error.issues },
        { status: 400 },
      );
    }

    // De-duplicate by id within the batch; the database ignores ids it already holds.
    const byId = new Map(parsed.data.inspections.map((item) => [item.id, item]));
    const uniqueIds = Array.from(byId.keys());

    let persisted: Awaited<ReturnType<typeof saveFieldInspections>>;
    try {
      persisted = await saveFieldInspections(session.organizationId, Array.from(byId.values()));
    } catch {
      // Not saved: answer with an error so the offline queue keeps these records pending and retries.
      return NextResponse.json(
        { error: "Field inspections could not be saved. They remain queued on this device; retry sync." },
        { status: 503 },
      );
    }

    return NextResponse.json(
      {
        status: "reconciled",
        organization_id: session.organizationId,
        posture: "read-only-air-gapped",
        synced_ids: uniqueIds,
        synced_count: uniqueIds.length,
        stored: persisted.stored,
        newly_stored_count: persisted.insertedCount,
        reconciled_at: new Date().toISOString(),
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Field sync failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
