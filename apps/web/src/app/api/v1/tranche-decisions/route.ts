import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { recordSecurityAuditEvent } from "@/lib/auth-store";
import { isDatabaseConfigured } from "@/lib/db";
import { listGateEvaluations, recordGateEvaluation } from "@/lib/governance-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { evaluateTranches } from "@/lib/tranche-evaluation";

const RecordGateRequestSchema = z.object({
  confidenceOverride: z.number().min(0).max(100).nullable().default(null),
  collectionOverride: z.number().min(0).max(100).nullable().default(null),
  scenarioNote: z.string().trim().max(240).optional().default(""),
});

export async function GET(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "15");
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.trunc(rawLimit)), 50) : 15;

  try {
    const evaluations = await listGateEvaluations(session.organizationId, limit);
    return NextResponse.json(
      {
        evaluations,
        persistence: isDatabaseConfigured() ? "postgres" : "memory",
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to load tranche gate decision log.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  if (session.role === "ERC Compliance Read-Only") {
    return NextResponse.json(
      { error: "Read-only compliance role cannot record tranche gate evaluations." },
      { status: 403 },
    );
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.reason }, { status: 403 });
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`tranche-decisions:${session.sub}:${clientIp}`, 30, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Tranche evaluation logging rate limit exceeded." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request payload." }, { status: 400 });
  }

  const parsed = RecordGateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid tranche evaluation parameters.",
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const { confidenceOverride, collectionOverride, scenarioNote } = parsed.data;
  const isSimulated = confidenceOverride !== null || collectionOverride !== null;
  const scenario: "LIVE" | "SIMULATED" = isSimulated ? "SIMULATED" : "LIVE";

  const noteParts: string[] = [];
  if (scenarioNote.length > 0) {
    noteParts.push(scenarioNote);
  }
  if (confidenceOverride !== null) {
    noteParts.push(`Conf override ${confidenceOverride.toFixed(1)}%`);
  }
  if (collectionOverride !== null) {
    noteParts.push(`Coll eff override ${collectionOverride.toFixed(1)}%`);
  }
  const resolvedNote = noteParts.length > 0 ? noteParts.join(" · ") : null;

  try {
    const tranches = evaluateTranches({ confidenceOverride, collectionOverride });
    const evaluation = await recordGateEvaluation({
      organizationId: session.organizationId,
      tranches,
      scenario,
      scenarioNote: resolvedNote,
      decidedBy: session.sub,
      decidedByName: session.fullName,
    });

    await recordSecurityAuditEvent({
      organizationId: session.organizationId,
      actorUserId: session.sub,
      eventType: "TRANCHE_GATE_EVALUATED",
      ipAddress: clientIp,
    });

    return NextResponse.json({ evaluation }, { status: 201 });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to record tranche gate evaluation.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
