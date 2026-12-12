import { NextResponse } from "next/server";
import { z } from "zod";
import { attachSessionCookies, verifyCsrfAndOrigin } from "@/lib/auth";
import { createUserAccount, recordSecurityAuditEvent } from "@/lib/auth-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { AuthRoleSchema, signSessionToken } from "@/lib/session-token";
import { HardenedPasswordSchema } from "@/lib/schemas";

const SignupPayloadSchema = z.object({
  fullName: z.string().trim().min(2, "Full name is required.").max(120),
  email: z.email("Enter a valid corporate email address.").max(160),
  organizationName: z.string().trim().min(2, "Organization name is required.").max(120),
  role: AuthRoleSchema,
  password: HardenedPasswordSchema,
});

export async function POST(request: Request): Promise<NextResponse> {
  const originCheck = await verifyCsrfAndOrigin(request, { requireCsrfToken: false });
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.reason }, { status: 403 });
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`signup:${clientIp}`, 10, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many sign-up attempts. Please retry shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = SignupPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      { error: firstIssue ? firstIssue.message : "Invalid sign-up payload." },
      { status: 400 },
    );
  }

  try {
    const user = await createUserAccount(parsed.data);
    const token = await signSessionToken({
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
      eventType: "signup_success",
      ipAddress: clientIp,
    });

    const response = NextResponse.json({ user }, { status: 201 });
    attachSessionCookies(response, token);
    return response;
  } catch (error: unknown) {
    console.error("Signup error:", error);
    const message = error instanceof Error ? error.message : "Unable to register account.";
    const status = message.toLowerCase().includes("already exists") ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
