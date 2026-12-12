import { NextResponse } from "next/server";
import { z } from "zod";
import { attachSessionCookies, verifyCsrfAndOrigin } from "@/lib/auth";
import { recordSecurityAuditEvent } from "@/lib/auth-store";
import { acceptInvitationByToken, lookupInvitationByToken } from "@/lib/members-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { HardenedPasswordSchema } from "@/lib/schemas";
import { signSessionToken } from "@/lib/session-token";

const AcceptInviteSchema = z.object({
  fullName: z.string().trim().min(2, "Full name is required.").max(120),
  password: HardenedPasswordSchema,
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await context.params;
  try {
    const found = await lookupInvitationByToken(token);
    if (found === null) {
      return NextResponse.json({ error: "Invitation link not found." }, { status: 404 });
    }

    return NextResponse.json(
      {
        email: found.invitation.email,
        role: found.invitation.role,
        expiresAt: found.invitation.expiresAt,
        status: found.invitation.status,
        organizationName: found.organizationName,
      },
      { status: 200 },
    );
  } catch (error: unknown) {
    console.error("Invite lookup error:", error);
    return NextResponse.json({ error: "Unable to inspect invitation." }, { status: 500 });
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
  const rate = await consumeRateLimit(`invite-accept:${clientIp}`, 15, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many invitation acceptance attempts. Please retry shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = AcceptInviteSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { error: firstIssue ? firstIssue.message : "Invalid invitation acceptance payload." },
      { status: 400 },
    );
  }

  const { token } = await context.params;

  try {
    const user = await acceptInvitationByToken({
      rawToken: token,
      fullName: parsed.data.fullName,
      password: parsed.data.password,
    });

    const sessionToken = await signSessionToken({
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      organizationId: user.organizationId,
      organizationName: user.organizationName,
      role: user.role,
      isOrgAdmin: user.isOrgAdmin,
    });

    await recordSecurityAuditEvent({
      organizationId: user.organizationId,
      actorUserId: user.id,
      eventType: "invitation_accepted",
      ipAddress: clientIp,
    });

    const response = NextResponse.json({ user }, { status: 201 });
    attachSessionCookies(response, sessionToken);
    return response;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unable to accept invitation.";
    const status = message.toLowerCase().includes("already exists") ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
