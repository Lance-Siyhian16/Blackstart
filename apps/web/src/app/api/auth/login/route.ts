import { NextResponse } from "next/server";
import { z } from "zod";
import { attachSessionCookies, verifyCsrfAndOrigin } from "@/lib/auth";
import {
  AccountDeactivatedError,
  authenticateUser,
  recordSecurityAuditEvent,
} from "@/lib/auth-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { signSessionToken } from "@/lib/session-token";

const LoginPayloadSchema = z.object({
  email: z.email("Enter a valid email address.").max(160),
  password: z.string().min(1, "Password is required.").max(128),
});

export async function POST(request: Request): Promise<NextResponse> {
  const originCheck = await verifyCsrfAndOrigin(request, { requireCsrfToken: false });
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.reason }, { status: 403 });
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`login:${clientIp}`, 15, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Please wait before retrying." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = LoginPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please provide a valid corporate email and password." },
      { status: 400 },
    );
  }

  try {
    const user = await authenticateUser(parsed.data.email, parsed.data.password);
    if (user === null) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }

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
      eventType: "login_success",
      ipAddress: clientIp,
    });

    const response = NextResponse.json({ user }, { status: 200 });
    attachSessionCookies(response, token);
    return response;
  } catch (error: unknown) {
    if (error instanceof AccountDeactivatedError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Authentication service error. Please try again." },
      { status: 500 },
    );
  }
}
