import type { AuthRole } from "@/lib/session-token";

/**
 * Which signed-in roles may open which screens. Enforced on the server by src/proxy.ts for every
 * page request, and used by the app shell to hide links a role cannot open. API routes keep their
 * own write checks (for example, the ERC read-only role cannot upload or record decisions).
 *
 * Kept free of server-only imports so both the proxy and client components can use it.
 */

export type Screen = "macro-shield" | "feeders" | "tranches" | "erc-report" | "field" | "members";

const ALL_ROLES: readonly AuthRole[] = [
  "CEO Portfolio View",
  "EC General Manager",
  "Field Auditor",
  "ERC Compliance Read-Only",
];

/** Roles allowed on each screen. Members is further limited to organization admins. */
export const SCREEN_ROLES: Record<Screen, readonly AuthRole[]> = {
  "macro-shield": ["CEO Portfolio View", "EC General Manager", "ERC Compliance Read-Only"],
  feeders: ALL_ROLES,
  tranches: ["CEO Portfolio View", "EC General Manager", "ERC Compliance Read-Only"],
  "erc-report": ALL_ROLES,
  field: ["CEO Portfolio View", "EC General Manager", "Field Auditor"],
  members: ALL_ROLES,
};

export const SCREEN_PATHS: Record<Screen, string> = {
  "macro-shield": "/dashboard/macro-shield",
  feeders: "/dashboard/feeders",
  tranches: "/dashboard/tranches",
  "erc-report": "/dashboard/erc-report",
  field: "/field",
  members: "/dashboard/members",
};

const SCREEN_ORDER: readonly Screen[] = [
  "macro-shield",
  "feeders",
  "tranches",
  "erc-report",
  "field",
  "members",
];

/** The screen a path belongs to, or null for paths that are not role-gated screens. */
export function screenForPath(pathname: string): Screen | null {
  for (const screen of SCREEN_ORDER) {
    const base = SCREEN_PATHS[screen];
    if (pathname === base || pathname.startsWith(`${base}/`)) {
      return screen;
    }
  }
  return null;
}

export function canOpenScreen(role: AuthRole, isOrgAdmin: boolean, screen: Screen): boolean {
  if (screen === "members" && !isOrgAdmin) {
    return false;
  }
  return SCREEN_ROLES[screen].includes(role);
}

/** Where each role lands after sign-in, and where a denied request is sent. */
export function homePathForRole(role: AuthRole): string {
  switch (role) {
    case "CEO Portfolio View":
      return SCREEN_PATHS["macro-shield"];
    case "EC General Manager":
      return SCREEN_PATHS.feeders;
    case "Field Auditor":
      return SCREEN_PATHS.field;
    case "ERC Compliance Read-Only":
      return SCREEN_PATHS["erc-report"];
  }
}
