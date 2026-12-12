import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { recordSecurityAuditEvent } from "@/lib/auth-store";
import { isDatabaseConfigured } from "@/lib/db";
import { createMacroRun, listMacroRuns } from "@/lib/governance-store";
import { runMacroStressServer } from "@/lib/macro-stress-server";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { MacroStressRequestSchema } from "@/lib/schemas";

const CreateMacroRunSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, "Enter a short scenario label.")
    .max(80, "Scenario label must be 80 characters or fewer."),
  params: MacroStressRequestSchema,
});

export async function GET(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "20");
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.trunc(rawLimit)), 50) : 20;

  try {
    const runs = await listMacroRuns(session.organizationId, limit);
    return NextResponse.json(
      {
        runs,
        persistence: isDatabaseConfigured() ? "postgres" : "memory",
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to load saved scenarios.";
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
      { error: "Read-only compliance role cannot persist macro scenario runs." },
      { status: 403 },
    );
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.reason }, { status: 403 });
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`macro-runs:${session.sub}:${clientIp}`, 30, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Scenario save rate limit exceeded." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request payload." }, { status: 400 });
  }

  const parsed = CreateMacroRunSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid macro scenario payload.",
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  try {
    const result = await runMacroStressServer(parsed.data.params);
    const run = await createMacroRun({
      organizationId: session.organizationId,
      label: parsed.data.label,
      params: parsed.data.params,
      result,
      createdBy: session.sub,
      createdByName: session.fullName,
    });

    await recordSecurityAuditEvent({
      organizationId: session.organizationId,
      actorUserId: session.sub,
      eventType: "MACRO_STRESS_RUN_SAVED",
      ipAddress: clientIp,
    });

    return NextResponse.json({ run }, { status: 201 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to save macro scenario run.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
