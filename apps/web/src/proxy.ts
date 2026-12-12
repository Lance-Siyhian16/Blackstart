import { NextResponse, type NextRequest } from "next/server";
import { canOpenScreen, homePathForRole, screenForPath } from "@/lib/access";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/session-token";

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const claims = await verifySessionToken(sessionToken);

  if (pathname.startsWith("/api/v1/")) {
    if (claims === null) {
      return NextResponse.json(
        { error: "Authentication required. Please sign in to access Blackstart APIs." },
        { status: 401 },
      );
    }
    return NextResponse.next();
  }

  if (pathname.startsWith("/dashboard") || pathname.startsWith("/field")) {
    if (claims === null) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }

    const home = homePathForRole(claims.role);

    // /dashboard itself has no page: send each role to its own home screen.
    if (pathname === "/dashboard" || pathname === "/dashboard/") {
      return NextResponse.redirect(new URL(home, request.url));
    }

    // Server-side page access by the signed-in role (and the org-admin flag for Members).
    const screen = screenForPath(pathname);
    if (screen !== null && !canOpenScreen(claims.role, claims.isOrgAdmin, screen)) {
      const homeUrl = new URL(home, request.url);
      homeUrl.searchParams.set("denied", screen);
      return NextResponse.redirect(homeUrl);
    }
    return NextResponse.next();
  }

  if ((pathname === "/login" || pathname === "/signup") && claims !== null) {
    return NextResponse.redirect(new URL(homePathForRole(claims.role), request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/dashboard",
    "/dashboard/:path*",
    "/field",
    "/field/:path*",
    "/api/v1/:path*",
    "/login",
    "/signup",
  ],
};
