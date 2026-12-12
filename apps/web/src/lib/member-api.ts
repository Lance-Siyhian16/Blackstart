import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { isCurrentUserOrgAdmin } from "@/lib/members-store";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import type { SessionClaims } from "@/lib/session-token";

export const UuidParamSchema = z.uuid();

export type AdminGuardResult =
  | { ok: true; session: SessionClaims; clientIp: string }
  | { ok: false; response: NextResponse };

/**
 * Shared guard for organization-admin member & invitation mutation routes:
 * enforces authenticated session, double-submit CSRF + origin, live admin check, and rate limit.
 */
export async function authorizeOrgAdminMutation(
  request: Request,
  rateKeyPrefix: string,
): Promise<AdminGuardResult> {
  const session = await getServerSession();
  if (session === null) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Authentication required." }, { status: 401 }),
    };
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return {
      ok: false,
      response: NextResponse.json({ error: csrf.reason }, { status: 403 }),
    };
  }

  const isAdmin = await isCurrentUserOrgAdmin(
    session.sub,
    session.organizationId,
    session.isOrgAdmin,
  );
  if (!isAdmin) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Only organization admins can manage members and invitations." },
        { status: 403 },
      ),
    };
  }

  const clientIp = getClientIp(request);
  const rate = await consumeRateLimit(`${rateKeyPrefix}:${session.sub}:${clientIp}`, 40, 60_000);
  if (!rate.allowed) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Member governance rate limit exceeded. Please retry shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
      ),
    };
  }

  return { ok: true, session, clientIp };
}
