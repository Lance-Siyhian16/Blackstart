import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyCsrfAndOrigin } from "@/lib/auth";
import { recordSecurityAuditEvent } from "@/lib/auth-store";
import { consumePasswordResetToken, lookupPasswordResetToken } from "@/lib/members-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { HardenedPasswordSchema } from "@/lib/schemas";

const ResetPasswordSchema = z.object({
  password: HardenedPasswordSchema,
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await context.params;
  try {
    const result = await lookupPasswordResetToken(token);
    return NextResponse.json(result, { status: result.valid ? 200 : 404 });
  } catch (error: unknown) {
    console.error("Reset token lookup error:", error);
    return NextResponse.json({ error: "Unable to validate reset link." }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const originCheck = await verifyCsrfAndOrigin(request, { requireCsrfToken: false });
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.reason }, { status: 403 });
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`reset-password:${clientIp}`, 15, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many password reset attempts. Please retry shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = ResetPasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { error: firstIssue ? firstIssue.message : "Invalid password payload." },
      { status: 400 },
    );
  }

  const { token } = await context.params;

  try {
    const result = await consumePasswordResetToken({
      rawToken: token,
      newPassword: parsed.data.password,
    });

    await recordSecurityAuditEvent({
      organizationId: result.organizationId,
      actorUserId: result.userId,
      eventType: "password_reset_completed",
      ipAddress: clientIp,
    });

    return NextResponse.json(
      { status: "password_updated", email: result.email },
      { status: 200 },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unable to reset password.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
