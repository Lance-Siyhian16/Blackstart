import { NextResponse } from "next/server";
import { getServerSession, verifyCsrfAndOrigin } from "@/lib/auth";
import { runMacroStressServer } from "@/lib/macro-stress-server";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { MacroStressRequestSchema } from "@/lib/schemas";

export async function POST(request: Request): Promise<NextResponse> {
  const session = await getServerSession();
  if (session === null) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const csrf = await verifyCsrfAndOrigin(request, { requireCsrfToken: true });
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.reason }, { status: 403 });
  }

  const rate = await consumeRateLimit(`macro:${session.sub}:${getClientIp(request)}`, 90, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Simulation rate limit exceeded." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  try {
    const rawJson: unknown = await request.json();
    const parsedRequest = MacroStressRequestSchema.safeParse(rawJson);

    if (!parsedRequest.success) {
      return NextResponse.json(
        { error: "Invalid macro stress parameters.", issues: parsedRequest.error.issues },
        { status: 400 },
      );
    }

    const simulation = await runMacroStressServer(parsedRequest.data);
    return NextResponse.json(simulation, { status: 200 });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to run macro stress simulation.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
