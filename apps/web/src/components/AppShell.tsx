"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowRight,
  Compass,
  FileCheck2,
  GitBranch,
  LogOut,
  Menu,
  Moon,
  ShieldAlert,
  Sun,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { AntigravityGridCanvas } from "@/components/AntigravityGridCanvas";
import { canOpenScreen, screenForPath } from "@/lib/access";
import { BlackstartLogo } from "@/components/BlackstartLogo";
import { formatManilaTimestamp } from "@/lib/ph-format";
import { BLACKSTART_ROLES, useBlackstartRbac, type BlackstartRole } from "@/lib/rbac";
import { useBlackstartTheme } from "@/lib/theme";

const WORKSPACE_LINKS = [
  { href: "/dashboard/macro-shield", label: "Macro Shield", sub: "Pax Silica & Monte Carlo", icon: ShieldAlert },
  { href: "/dashboard/feeders", label: "Feeder Triage", sub: "Isolation Forest & CSV ETL", icon: Activity },
  { href: "/dashboard/tranches", label: "Capital Tranches", sub: "Gate Locks & ROI", icon: GitBranch },
  { href: "/dashboard/erc-report", label: "ERC Report", sub: "Loss Segregation & Sign-Off", icon: FileCheck2 },
  { href: "/field", label: "Field PWA", sub: "Offline IndexedDB Sync", icon: WifiOff },
  { href: "/dashboard/members", label: "Members", sub: "Invitations & Roles", icon: Users },
] as const;

const PROGRAM_NAV_LINKS = [
  { href: "/", label: "Overview", exact: true },
  { href: "/#architecture", label: "Workflows", exact: false },
  { href: "/#ec-portfolio", label: "Portfolio", exact: false },
  { href: "/#security", label: "Controls", exact: false },
  { href: "/dashboard/erc-report", label: "ERC Filing", exact: true },
] as const;

function ThemeSwitcher() {
  const { theme, setTheme } = useBlackstartTheme();

  return (
    <div
      role="group"
      aria-label="Color theme"
      className="inline-flex border border-border-strong bg-panel font-mono text-[11px]"
    >
      <button
        type="button"
        aria-pressed={theme === "dark"}
        onClick={() => setTheme("dark")}
        className={`inline-flex items-center gap-1 px-2.5 py-1.5 transition-colors ${
          theme === "dark"
            ? "bg-cyan-live font-semibold text-on-accent"
            : "text-text-muted hover:bg-surface hover:text-text-primary"
        }`}
      >
        <Moon className="size-3" aria-hidden="true" />
        <span>Black</span>
      </button>
      <button
        type="button"
        aria-pressed={theme === "light"}
        onClick={() => setTheme("light")}
        className={`inline-flex items-center gap-1 border-l border-border-strong px-2.5 py-1.5 transition-colors ${
          theme === "light"
            ? "bg-cyan-live font-semibold text-on-accent"
            : "text-text-muted hover:bg-surface hover:text-text-primary"
        }`}
      >
        <Sun className="size-3" aria-hidden="true" />
        <span>White</span>
      </button>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, activeRole, setActiveRole, logout } = useBlackstartRbac();
  const [manilaClock, setManilaClock] = useState<string>("--:--:-- PHT");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isPublicRoute =
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/reset-password/");

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      setManilaClock(formatManilaTimestamp(new Date()));
    }, 0);
    const intervalId = window.setInterval(() => {
      setManilaClock(formatManilaTimestamp(new Date()));
    }, 1000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, []);

  if (isPublicRoute) {
    return (
      <div className="relative flex min-h-screen flex-col bg-obsidian text-text-primary">
        <AntigravityGridCanvas mode="backdrop" showControls={true} />

        <header className="relative z-20 print:hidden">
          {/* Tier 1: Institutional Brand Bar */}
          <div className="border-b border-border-hairline bg-panel/95">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
              <Link href="/" className="inline-flex items-center">
                <BlackstartLogo size="md" />
              </Link>

              <div className="flex flex-wrap items-center gap-2.5">
                <ThemeSwitcher />
                {user !== null ? (
                  <>
                    <Link
                      href="/dashboard/macro-shield"
                      className="inline-flex items-center gap-1.5 bg-cyan-live px-4 py-2 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-hover"
                    >
                      <span>Open console</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        void logout();
                      }}
                      className="border border-border-strong bg-panel px-3.5 py-2 text-xs font-medium text-text-muted transition-colors hover:bg-surface hover:text-text-primary"
                    >
                      Sign out
                    </button>
                  </>
                ) : (
                  <>
                    <Link
                      href="/login"
                      className="border border-border-strong bg-panel px-4 py-2 text-xs font-semibold text-text-primary transition-colors hover:bg-surface"
                    >
                      Sign in
                    </Link>
                    <Link
                      href="/signup"
                      className="inline-flex items-center gap-1.5 bg-cyan-live px-4 py-2 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-hover"
                    >
                      <span>Create account</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Tier 2: Program Band */}
          <div className="border-b border-border-hairline bg-surface-elevated/95">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-5 sm:px-8">
              <span className="py-2.5 font-display text-lg font-semibold tracking-tight text-ink-slate">
                Grid Capital Governance
              </span>

              <nav aria-label="Program navigation" className="flex flex-wrap items-center">
                {PROGRAM_NAV_LINKS.map((item) => {
                  const isActive = item.exact && pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={isActive ? "page" : undefined}
                      className={
                        isActive
                          ? "bg-tab-active px-4 py-3 text-sm font-medium text-tab-active-text"
                          : "px-4 py-3 text-sm font-medium text-ink-slate transition-colors hover:bg-tab-hover"
                      }
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
            </div>
          </div>
        </header>

        <div className="relative z-10 flex flex-1 flex-col">{children}</div>
      </div>
    );
  }

  // Show only the modules the signed-in role can open (the server enforces the same rule).
  const visibleWorkspaceLinks =
    user === null
      ? WORKSPACE_LINKS
      : WORKSPACE_LINKS.filter((item) => {
          const screen = screenForPath(item.href);
          return screen === null || canOpenScreen(user.role, user.isOrgAdmin, screen);
        });
  const currentRoleMeta = BLACKSTART_ROLES.find((item) => item.role === activeRole);
  const activeWorkspaceItem = WORKSPACE_LINKS.find((item) => pathname.startsWith(item.href));

  return (
    <div className="relative flex min-h-screen bg-obsidian text-text-primary">
      <AntigravityGridCanvas mode="backdrop" showControls={true} />

      {/* Desktop Left Sidebar Rail */}
      <aside className="relative z-20 hidden w-64 shrink-0 flex-col justify-between border-r border-border-hairline bg-panel/94 p-5 lg:sticky lg:top-0 lg:flex lg:h-screen lg:overflow-y-auto print:hidden">
        <div className="space-y-6">
          <Link href="/" className="inline-flex items-center px-1">
            <BlackstartLogo size="sm" subtitle="Governance Console" />
          </Link>

          <nav aria-label="Workspace modules">
            <div className="px-1 pb-2 font-mono text-[10px] tracking-widest text-text-muted">
              MODULES
            </div>
            <div className="divide-y divide-border-subtle border-y border-border-subtle">
              {visibleWorkspaceLinks.map((item) => {
                const Icon = item.icon;
                const isActive = pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={isActive ? "page" : undefined}
                    className={
                      isActive
                        ? "flex items-start gap-3 border-l-3 border-l-cyan-live bg-accent-soft px-3 py-3 text-accent-hover"
                        : "flex items-start gap-3 border-l-3 border-l-transparent px-3 py-3 text-text-primary transition-colors hover:bg-surface hover:text-cyan-live"
                    }
                  >
                    <Icon
                      className={`mt-0.5 size-4 shrink-0 ${
                        isActive ? "text-cyan-live" : "text-text-muted"
                      }`}
                      aria-hidden="true"
                    />
                    <div>
                      <div className={`text-xs ${isActive ? "font-semibold" : "font-medium"}`}>
                        {item.label}
                      </div>
                      <div className="mt-0.5 text-[11px] text-text-muted">{item.sub}</div>
                    </div>
                  </Link>
                );
              })}
            </div>

            <Link
              href="/"
              className="mt-4 flex items-center gap-2.5 px-2.5 py-2 text-xs text-text-muted transition-colors hover:text-cyan-live"
            >
              <Compass className="size-4" aria-hidden="true" />
              <span>Public Overview</span>
            </Link>
          </nav>
        </div>

        <div className="space-y-2.5 border-t border-border-hairline pt-4">
          <div className="border border-border-hairline bg-surface p-3">
            <div className="flex items-center justify-between gap-2 text-[11px] text-text-muted">
              <span>Signed in</span>
              {user?.isOrgAdmin === true && (
                <span className="border border-cyan-live/35 bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent-hover">
                  Admin
                </span>
              )}
            </div>
            <div className="mt-1 truncate text-xs font-semibold text-text-primary">
              {user?.fullName ?? "Executive Session"}
            </div>
            <div className="truncate font-mono text-[11px] text-text-muted">
              {user?.email ?? "Authenticated Tenant"}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              void logout();
            }}
            className="flex w-full items-center justify-center gap-2 border border-border-strong bg-panel px-3.5 py-2 text-xs font-medium text-text-muted transition-colors hover:border-red-bleed/50 hover:text-red-bleed"
          >
            <LogOut className="size-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace Area */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-border-hairline bg-surface/94 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 lg:px-10">
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label="Toggle workspace menu"
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                className="inline-flex size-9 items-center justify-center border border-border-strong bg-panel text-text-primary lg:hidden"
              >
                {mobileMenuOpen ? (
                  <X className="size-4" aria-hidden="true" />
                ) : (
                  <Menu className="size-4" aria-hidden="true" />
                )}
              </button>

              <nav aria-label="Breadcrumb" className="hidden items-center gap-1.5 text-xs text-text-muted md:flex">
                <Link href="/" className="text-cyan-live hover:underline">
                  Home
                </Link>
                <span aria-hidden="true">»</span>
                <span>Console</span>
                {activeWorkspaceItem !== undefined && (
                  <>
                    <span aria-hidden="true">»</span>
                    <span className="font-medium text-text-primary">{activeWorkspaceItem.label}</span>
                  </>
                )}
              </nav>

              <span className="tabular-nums-mono text-xs text-text-muted">
                {manilaClock}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <ThemeSwitcher />
              <label htmlFor="rbac-role-select" className="sr-only">
                Active Governance View
              </label>
              <select
                id="rbac-role-select"
                value={activeRole}
                onChange={(event) => setActiveRole(event.target.value as BlackstartRole)}
                className="border border-border-strong bg-panel px-3 py-1.5 font-mono text-xs text-text-primary"
              >
                {BLACKSTART_ROLES.map((entry) => (
                  <option key={entry.role} value={entry.role}>
                    {entry.badge}: {entry.role}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {currentRoleMeta !== undefined && (
            <div className="border-t border-border-subtle bg-panel/94 px-5 py-1.5 text-xs text-text-muted lg:px-10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="font-mono text-cyan-live">{currentRoleMeta.badge}</strong> —{" "}
                  {currentRoleMeta.scopeSummary}
                </span>
                <span className="tabular-nums-mono text-[11px]">
                  ERC BENCHMARK: 5.72% · ERC CAPS C1: 12% · C2: 10.25% · C3: 8.25%
                </span>
              </div>
            </div>
          )}

          {mobileMenuOpen && (
            <nav
              aria-label="Mobile workspace navigation"
              className="border-t border-border-hairline bg-panel p-4 lg:hidden"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                {visibleWorkspaceLinks.map((item) => {
                  const Icon = item.icon;
                  const isActive = pathname.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className={
                        isActive
                          ? "flex items-center gap-2.5 border border-cyan-live bg-accent-soft px-3 py-2.5 text-xs font-semibold text-accent-hover"
                          : "flex items-center gap-2.5 border border-border-hairline bg-surface px-3 py-2.5 text-xs text-text-primary"
                      }
                    >
                      <Icon className="size-4" aria-hidden="true" />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border-hairline pt-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-text-primary">
                    <span className="truncate">{user?.fullName ?? "Executive Session"}</span>
                    {user?.isOrgAdmin === true && (
                      <span className="border border-cyan-live/35 bg-accent-soft px-1.5 py-0.5 font-mono text-[9px] font-semibold text-accent-hover">
                        Admin
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-text-muted">
                    {user?.email ?? "Authenticated Tenant"}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Link
                    href="/"
                    onClick={() => setMobileMenuOpen(false)}
                    className="border border-border-strong bg-panel px-3 py-2 text-xs text-text-muted hover:text-text-primary"
                  >
                    Overview
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void logout();
                    }}
                    className="inline-flex items-center gap-1.5 border border-red-bleed/45 bg-red-soft px-3 py-2 text-xs font-medium text-red-bleed"
                  >
                    <LogOut className="size-3.5" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                </div>
              </div>
            </nav>
          )}
        </header>

        <div className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 sm:px-8 lg:px-10 lg:py-10 print:max-w-none print:p-0">
          {children}
        </div>
      </div>
    </div>
  );
}
