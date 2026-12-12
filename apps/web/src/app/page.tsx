import Link from "next/link";
import {
  ArrowRight,
  DatabaseZap,
  FileCheck2,
  GitBranch,
  Lock,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  Users,
  WifiOff,
  Zap,
} from "lucide-react";
import { BlackstartLogo } from "@/components/BlackstartLogo";
import { RevealOnScroll } from "@/components/RevealOnScroll";
import { disaggregateFeedersFallback } from "@/lib/domain-engines";
import {
  ERC_CAP_CLUSTER_1_PCT,
  ERC_CAP_CLUSTER_2_PCT,
  ERC_CAP_CLUSTER_3_PCT,
  formatPHPCompact,
  MERALCO_BENCHMARK_DSL_PCT,
  MERALCO_RETAIL_RATE_PHP_KWH,
} from "@/lib/ph-format";
import { LUZON_WESM_TICKERS, PARTNER_ECS, PORTFOLIO_FEEDERS_45 } from "@/lib/ph-grid-data";

const PILLARS = [
  {
    title: "Feeder Loss Triage",
    href: "/dashboard/feeders",
    icon: TrendingDown,
    metric: "45 feeders · 3 rural ECs",
    summary:
      "Isolation Forest separates technical overload from non-technical pilferage and ranks every feeder by the monthly peso cost of losses above its ERC cap.",
  },
  {
    title: "Performance-Gated Capital Tranches",
    href: "/dashboard/tranches",
    icon: GitBranch,
    metric: "95% data confidence gate",
    summary:
      "Disbursement locks hold a cooperative's next CAPEX tranche whenever billing confidence drops below 95% or the 3-month rolling loss misses its contracted milestone.",
  },
  {
    title: "Macro Fuel & Pax Silica Shield",
    href: "/dashboard/macro-shield",
    icon: ShieldAlert,
    metric: "1,000-path Monte Carlo",
    summary:
      "Sets a Safe Provincial CAPEX Ceiling by stress-testing utility liquidity against LNG and coal shocks, El Niño hydro derating and New Clark City load draws.",
  },
] as const;

const MORE_MODULES = [
  {
    title: "ERC Loss Segregation Report",
    href: "/dashboard/erc-report",
    icon: FileCheck2,
    summary: "Printable system-loss filings backed by append-only SHA-256 sign-offs.",
  },
  {
    title: "Field Auditor App",
    href: "/field",
    icon: WifiOff,
    summary: "Offline inspection log with GPS, saved to the server when signal returns.",
  },
  {
    title: "Members & Access",
    href: "/dashboard/members",
    icon: Users,
    summary: "Invitations, role assignments, reset links and deactivation for admins.",
  },
] as const;

const SECURITY_CONTROLS = [
  {
    title: "Read-only toward the grid",
    detail:
      "No SCADA breaker or actuator write paths anywhere. Telemetry flows one way, into governance analytics only.",
    icon: ShieldCheck,
  },
  {
    title: "RA 10173 account pseudonymization",
    detail:
      "Consumer account numbers are hashed on the server with SHA-256 and a tenant salt before storage or model scoring.",
    icon: Lock,
  },
  {
    title: "Tenant-scoped Postgres RLS",
    detail:
      "Every business table forces row-level security on the session's organization, enforced by a database role that cannot bypass it.",
    icon: DatabaseZap,
  },
] as const;

const SECTION_EYEBROW = "font-mono text-xs font-semibold tracking-wide text-cyan-live";

export default function ExecutiveEntryPage() {
  const baselinePortfolio = disaggregateFeedersFallback(
    "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
    PORTFOLIO_FEEDERS_45,
    95.4,
    12.5,
    0,
  );

  return (
    <div className="flex flex-1 flex-col bg-transparent text-text-primary">
      <RevealOnScroll />

      {/* Hero: the shell's quiet mesh shows at the edges; a fade keeps it away from the copy. */}
      <section
        id="overview"
        className="relative flex min-h-[78vh] items-center overflow-hidden border-b border-border-hairline"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_64%_60%_at_50%_50%,var(--bs-obsidian)_0%,color-mix(in_srgb,var(--bs-obsidian)_82%,transparent)_55%,transparent_100%)]"
        />

        <div className="relative z-10 mx-auto w-full max-w-7xl px-5 py-20 sm:px-8 lg:py-28">
          <div data-reveal-group="" className="mx-auto max-w-4xl space-y-7 text-center">
            <div className="inline-flex items-center gap-2 border border-cyan-live/40 bg-accent-soft px-4 py-1.5 font-mono text-xs font-semibold tracking-wide text-accent-hover">
              Philippine distribution utility capital governance
            </div>

            <h1 className="font-display text-5xl font-bold leading-[1.04] tracking-tight text-text-primary sm:text-7xl">
              Stabilize Rural Electric Cooperatives Without Risking Core Grid Liquidity.
            </h1>

            <p className="mx-auto max-w-2xl text-base/relaxed text-ink-slate sm:text-lg/relaxed">
              Built for private Philippine distribution utilities (benchmark{" "}
              <span className="tabular-nums-mono font-semibold text-text-primary">
                {MERALCO_BENCHMARK_DSL_PCT}% DSL
              </span>
              ,{" "}
              <span className="tabular-nums-mono font-semibold text-text-primary">
                ₱{MERALCO_RETAIL_RATE_PHP_KWH.toFixed(2)}/kWh
              </span>
              ) running performance-gated turnarounds of rural cooperatives losing 14% to 19% of
              their energy, amid WESM volatility and the Pax Silica demand shock.
            </p>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-2.5 bg-cyan-live px-6 py-3.5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-hover"
              >
                <Zap className="size-4" aria-hidden="true" />
                <span>Open the console</span>
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
              <Link
                href="/signup"
                className="inline-flex items-center gap-2 border border-border-strong bg-panel/90 px-6 py-3.5 text-sm font-semibold text-text-primary transition-colors hover:bg-surface"
              >
                Create account
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Live Luzon grid and WESM snapshot */}
      <section
        id="baseline"
        aria-label="Luzon grid and WESM snapshot"
        className="border-b border-border-hairline bg-panel/90 py-12"
      >
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <span className={SECTION_EYEBROW}>Luzon grid &amp; IEMOP WESM clearing snapshot</span>
            <span className="tabular-nums-mono text-xs text-text-muted">Asia/Manila (UTC+8)</span>
          </div>

          <div data-reveal-group="" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {LUZON_WESM_TICKERS.map((tick) => (
              <div key={tick.intervalLabel} className="glass-card p-5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="tabular-nums-mono text-text-muted">
                    {tick.region} · {tick.intervalLabel}
                  </span>
                  <span
                    className={`font-mono font-semibold ${
                      tick.status === "NORMAL"
                        ? "text-emerald-stable"
                        : tick.status === "YELLOW ALERT"
                          ? "text-amber-alert"
                          : "text-red-bleed"
                    }`}
                  >
                    {tick.status}
                  </span>
                </div>
                <div className="mt-3 flex items-baseline justify-between gap-2">
                  <span className="tabular-nums-mono text-2xl font-bold text-text-primary">
                    ₱{tick.clearingPricePhpKwh.toFixed(2)}
                    <span className="text-xs font-normal text-text-muted">/kWh</span>
                  </span>
                  <span className="tabular-nums-mono text-xs text-cyan-live">
                    {tick.reserveMarginMw} MW res.
                  </span>
                </div>
              </div>
            ))}

            <div className="glass-card border-red-bleed/40 p-5">
              <div className="font-mono text-xs font-semibold text-red-bleed">
                3-EC cost above cap
              </div>
              <div className="mt-3 flex items-baseline justify-between gap-2">
                <span className="tabular-nums-mono text-2xl font-bold text-text-primary">
                  {formatPHPCompact(baselinePortfolio.total_monthly_bleed_php)}
                  <span className="text-xs font-normal text-text-muted">/mo</span>
                </span>
                <span className="tabular-nums-mono text-xs text-text-muted">
                  {baselinePortfolio.portfolio_dsl_pct}% DSL
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Three-pillar decision architecture */}
      <section id="architecture" className="mx-auto w-full max-w-7xl px-5 py-20 sm:px-8">
        <div data-reveal="" className="mx-auto max-w-2xl text-center">
          <span className={SECTION_EYEBROW}>Integrated capital governance</span>
          <h2 className="mt-3 font-display text-4xl font-bold tracking-tight text-text-primary">
            Three Synchronized Modules for Turnaround Discipline
          </h2>
          <p className="mt-3 text-base/relaxed text-ink-slate">
            Each module enforces ERC loss caps, anomaly separation and automated tranche gates
            before provincial CAPEX leaves the balance sheet.
          </p>
        </div>

        <div data-reveal-group="" className="mt-10 grid gap-6 md:grid-cols-3">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <Link
                key={pillar.title}
                href={pillar.href}
                className="glass-panel interactive-lift group flex flex-col justify-between p-7 hover:border-cyan-live"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex size-11 items-center justify-center border border-cyan-live/40 bg-accent-soft text-cyan-live">
                      <Icon className="size-5" aria-hidden="true" />
                    </span>
                    <span className="tabular-nums-mono border border-border-strong px-3 py-1 text-xs text-text-muted">
                      {pillar.metric}
                    </span>
                  </div>
                  <h3 className="mt-6 font-display text-2xl font-bold leading-tight tracking-tight text-text-primary group-hover:text-cyan-live">
                    {pillar.title}
                  </h3>
                  <p className="mt-3 text-sm/relaxed text-ink-slate">{pillar.summary}</p>
                </div>

                <div className="mt-7 inline-flex items-center gap-2 text-sm font-semibold text-cyan-live">
                  <span>Enter module</span>
                  <ArrowRight className="size-4" aria-hidden="true" />
                </div>
              </Link>
            );
          })}
        </div>

        <div
          data-reveal-group=""
          className="mt-6 grid divide-y divide-border-hairline border border-border-hairline bg-panel/90 md:grid-cols-3 md:divide-x md:divide-y-0"
        >
          {MORE_MODULES.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.title}
                href={item.href}
                className="interactive-lift group flex items-start gap-3 p-5 hover:bg-surface"
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-cyan-live" aria-hidden="true" />
                <div>
                  <div className="font-display text-base font-semibold text-text-primary group-hover:text-cyan-live">
                    {item.title}
                  </div>
                  <p className="mt-1 text-sm/relaxed text-ink-slate">{item.summary}</p>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Partner cooperative baseline */}
      <section id="ec-portfolio" className="border-y border-border-hairline bg-surface/90 py-20">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div data-reveal="" className="flex flex-col items-center gap-4 text-center">
            <div>
              <span className={SECTION_EYEBROW}>24-month synthetic cooperative benchmarks</span>
              <h2 className="mt-3 font-display text-4xl font-bold tracking-tight text-text-primary">
                Target Turnaround Portfolio ({PORTFOLIO_FEEDERS_45.length} Feeders)
              </h2>
            </div>
            <p className="tabular-nums-mono text-xs text-text-muted">
              ERC caps · Cluster 1: {ERC_CAP_CLUSTER_1_PCT}% · Cluster 2: {ERC_CAP_CLUSTER_2_PCT}% ·
              Cluster 3: {ERC_CAP_CLUSTER_3_PCT}%
            </p>
          </div>

          <div data-reveal-group="" className="mt-10 grid gap-6 md:grid-cols-3">
            {PARTNER_ECS.map((ec) => (
              <div key={ec.ecCode} className="glass-card p-6">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-base font-bold text-text-primary">{ec.ecCode}</span>
                  <span
                    className={`tabular-nums-mono px-3 py-1 text-xs font-semibold ${
                      ec.dataConfidenceScore < 95
                        ? "bg-red-soft text-red-bleed"
                        : "bg-accent-soft text-emerald-stable"
                    }`}
                  >
                    Confidence {ec.dataConfidenceScore.toFixed(1)}%
                  </span>
                </div>
                <div className="mt-1.5 text-sm text-text-muted">
                  {ec.ecName} · {ec.province}
                </div>

                <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-border-hairline pt-5 text-xs">
                  <div>
                    <dt className="text-text-muted">Baseline system loss</dt>
                    <dd className="tabular-nums-mono mt-1 text-lg font-bold text-red-bleed">
                      {ec.baselineDslPct.toFixed(2)}%
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">ERC {ec.ercCluster} cap</dt>
                    <dd className="tabular-nums-mono mt-1 text-lg font-bold text-cyan-live">
                      {ec.ercCapPct.toFixed(2)}%
                    </dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Security and compliance posture */}
      <section id="security" className="mx-auto w-full max-w-7xl px-5 py-20 sm:px-8">
        <div data-reveal="" className="mx-auto max-w-2xl text-center">
          <span className="font-mono text-xs font-semibold tracking-wide text-emerald-stable">
            Defense in depth
          </span>
          <h2 className="mt-3 font-display text-4xl font-bold tracking-tight text-text-primary">
            Fortified for Philippine Energy &amp; Privacy Regulation
          </h2>
        </div>

        <div data-reveal-group="" className="mt-10 grid gap-6 md:grid-cols-3">
          {SECURITY_CONTROLS.map((ctrl) => {
            const Icon = ctrl.icon;
            return (
              <div key={ctrl.title} className="glass-card p-6">
                <Icon className="size-5 text-emerald-stable" aria-hidden="true" />
                <h3 className="mt-4 font-display text-xl font-bold tracking-tight text-text-primary">
                  {ctrl.title}
                </h3>
                <p className="mt-2 text-sm/relaxed text-ink-slate">{ctrl.detail}</p>
              </div>
            );
          })}
        </div>
      </section>

      <footer className="border-t border-border-hairline bg-surface-elevated/94 py-8">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-4 px-5 text-xs text-text-muted sm:flex-row sm:items-center sm:px-8">
          <div className="flex flex-wrap items-center gap-4">
            <BlackstartLogo size="sm" showSubtitle={false} />
            <span className="font-mono">Read-only toward the grid · RA 10173 compliant · Asia/Manila</span>
          </div>
          <div className="flex items-center gap-5">
            <Link href="/login" className="text-cyan-live hover:underline">
              Sign in
            </Link>
            <Link href="/signup" className="text-cyan-live hover:underline">
              Create account
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
