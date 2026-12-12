import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { recordSecurityAuditEvent } from "@/lib/auth-store";
import { isDatabaseConfigured } from "@/lib/db";
import {
  canonicalErcReportFigures,
  currentManilaReportPeriod,
  SIGNATORY_SLOTS,
} from "@/lib/erc-report";
import {
  createErcSignoff,
  DuplicateSignoffError,
  listErcSignoffs,
} from "@/lib/erc-signoffs-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const SignRequestSchema = z.object({
  slot: z.enum(["PREPARED", "REVIEWED", "APPROVED", "NOTED"]),
});

function computeReportDigest(period: string): string {
  return createHash("sha256").update(canonicalErcReportFigures(period), "utf8").digest("hex");
}

/**
 * List ERC report sign-offs for the current Asia/Manila reporting month alongside
 * the canonical SHA-256 fingerprint of the report figures.
 */
export async function GET(): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  try {
    const period = currentManilaReportPeriod();
    const signoffs = await listErcSignoffs(session.organizationId, period);
    return NextResponse.json(
      {
        report_period: period,
        report_digest: computeReportDigest(period),
        storage: isDatabaseConfigured() ? "postgres" : "memory",
        signoffs,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    console.error("ERC signoff list error:", error);
    return NextResponse.json({ error: "Could not load sign-offs." }, { status: 500 });
  }
}

/**
 * Append a role-verified executive sign-off for one line of the current period's ERC report.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.reason }, { status: 403 });
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`erc-signoff:${session.sub}:${clientIp}`, 20, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many sign-off attempts. Please retry shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid sign-off payload." }, { status: 400 });
  }

  const parsed = SignRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Unknown sign-off slot." }, { status: 400 });
  }

  const slot = parsed.data.slot;
  const slotSpec = SIGNATORY_SLOTS.find((entry) => entry.slot === slot);
  if (slotSpec === undefined || slotSpec.role !== session.role) {
    return NextResponse.json(
      {
        error: `Only an authenticated "${slotSpec?.role ?? "assigned"}" user can sign the "${slotSpec?.title ?? slot}" line.`,
      },
      { status: 403 },
    );
  }

  try {
    const period = currentManilaReportPeriod();
    const signoff = await createErcSignoff({
      organizationId: session.organizationId,
      reportPeriod: period,
      slot,
      signerUserId: session.sub,
      signerName: session.fullName,
      signerRole: session.role,
      reportDigest: computeReportDigest(period),
      ipAddress: clientIp,
    });

    await recordSecurityAuditEvent({
      organizationId: session.organizationId,
      actorUserId: session.sub,
      eventType: "erc_report_signed",
      ipAddress: clientIp,
    });

    return NextResponse.json({ signoff }, { status: 201 });
  } catch (error: unknown) {
    if (error instanceof DuplicateSignoffError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("ERC signoff create error:", error);
    return NextResponse.json({ error: "Could not record the sign-off." }, { status: 500 });
  }
}
