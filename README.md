<div align="center">

# ⚡ Blackstart

**Read-only, air-gapped telemetry & capital governance platform for Philippine Electric Cooperatives.**

[![Next.js](https://img.shields.io/badge/Next.js-16.4-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.164-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL_RLS-3ECF8E?style=flat-square&logo=supabase&logoColor=white)](https://supabase.com/)
[![OT Posture](https://img.shields.io/badge/OT_Posture-Read--Only_Air--Gapped-10B981?style=flat-square)](#security--compliance)
[![RA 10173](https://img.shields.io/badge/Privacy-RA_10173_SHA--256-22D3EE?style=flat-square)](#security--compliance)
[![Live Console](https://img.shields.io/badge/Live-Web_Console-22D3EE?style=flat-square)](https://blackstart-iota.vercel.app)

</div>

---

Blackstart helps Philippine Distribution Utilities stabilize struggling rural Electric Cooperatives (ECs) through performance-gated CAPEX tranches, ML-based feeder loss triage, and WESM macro-stress simulation. All operational telemetry is strictly one-way and read-only, with zero write paths to physical breakers or SCADA controls.

---

## System Demo

![Blackstart Interactive Walkthrough](docs/media/blackstart-demo.gif)

### Module Screenshots

| Macro Shield (100% Pax Silica Stress) | Feeder Triage & RA 10173 ETL |
| :---: | :---: |
| ![Macro Shield](docs/media/macro-shield.png) | ![Feeder Triage](docs/media/feeders-triage.png) |

| Capital Tranche Gate Locks | Offline-First Field Auditor PWA |
| :---: | :---: |
| ![Capital Tranches](docs/media/capital-tranches.png) | ![Field PWA](docs/media/field-pwa.png) |

---

## Live Deployments

| Service | Purpose | Live URL | Health Check |
| :--- | :--- | :--- | :--- |
| **Web Console** (`apps/web`) | Next.js executive dashboard & Field PWA | [blackstart-iota.vercel.app](https://blackstart-iota.vercel.app) | [`/api/health`](https://blackstart-iota.vercel.app/api/health) |
| **Analytics Engine** (`services/analytics`) | FastAPI Isolation Forest & Monte Carlo service | [blackstart-analytics.vercel.app](https://blackstart-analytics.vercel.app) | [`/health`](https://blackstart-analytics.vercel.app/health) |

---

## Core Modules

| Module | Route | What It Does |
| :--- | :--- | :--- |
| **Macro Shield** | `/dashboard/macro-shield` | 1,000-path Monte Carlo simulation for LNG/coal shocks, El Niño hydro derating, and 3 GW Pax Silica Luzon grid draws, plus ILP dispatch advisories. |
| **Feeder Triage** | `/dashboard/feeders` | Isolation Forest disaggregation separating Technical Overload from Non-Technical Pilferage, with hardened rural EC CSV ETL and ERC bleed ranking. |
| **Capital Tranches** | `/dashboard/tranches` | Performance-gated provincial CAPEX milestones that auto-lock when billing confidence drops below `95.0%` or rolling DSL misses targets, plus ERC audit export. |
| **ERC Report** | `/dashboard/erc-report` | Technical vs. non-technical loss segregation filing, PDF print export, and append-only SHA-256 executive sign-offs. |
| **Field PWA** | `/field` | Offline-first IndexedDB companion for provincial linemen to log GPS-tagged inspections in zero-signal areas and reconcile via idempotent UUID sync. |
| **Members** | `/dashboard/members` | Organization access governance: single-use teammate invitations, role & org-admin controls, password reset links, and account deactivation. |

---

## Architecture

```mermaid
flowchart LR
    U["Browser / Field PWA"] --> W["Next.js Web App<br/>(apps/web)"]
    W -->|"x-blackstart-internal-key"| A["FastAPI ML & Monte Carlo<br/>(services/analytics)"]
    W -->|"Parameterized SQL + RLS"| D[("Supabase PostgreSQL<br/>(db/migrations)")]
    W -.->|"Auto-fallback if ML offline"| TS["Deterministic TS Engines"]
```

---

## Quick Start

### 1. Local Development

```bash
git clone https://github.com/Lance-Siyhian16/Blackstart.git
cd Blackstart

# Copy environment template to the web app
cp .env.example apps/web/.env.local
# Populate BLACKSTART_SESSION_SECRET, BLACKSTART_TENANT_SALT, and optional DATABASE_URL

npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### 2. Full Stack with Docker

```bash
docker compose up --build
```

Starts PostgreSQL 18 (auto-applies `db/migrations/`), the FastAPI analytics engine on port `8000`, and the Next.js web console on port `3000`.

### 3. Hosted Database (Supabase)

`npm run build` runs `npm run db:migrate` first, which applies any new file in `db/migrations/` once and records it in `public.schema_migrations`. It skips itself when `DATABASE_URL` is not set. You can also run it by hand:

```bash
DATABASE_URL="postgresql://..." npm run db:migrate
```

Use a session-mode connection (Supabase's session pooler or a direct connection). Migrations from `005` on must stay idempotent.

---

## Security & Compliance

- **Air-Gapped OT Read-Only Posture:** Zero SCADA actuator or breaker write endpoints anywhere in the stack (`X-OT-Posture: read-only-air-gapped`).
- **RA 10173 Pseudonymization:** Consumer account numbers are hashed server-side with salted SHA-256 before persistence or ML processing; raw PII is never exposed in client bundles.
- **Hardened CSV Ingestion:** Strips spreadsheet formula-injection prefixes (`=`, `+`, `-`, `@`) and enforces a `10 MB` upload cap.
- **PostgreSQL Row-Level Security (RLS):** Every business table enforces `FORCE ROW LEVEL SECURITY` scoped to the session's `organization_id` claim, paired with `scrypt` password hashing, signed `HttpOnly` session cookies, and double-submit CSRF tokens.
- **Restricted Database Role:** The app logs in with the database owner's credentials but runs every statement as `blackstart_app`, a role that cannot bypass RLS (migration `007`). If that role is missing, requests fail instead of running with owner rights.
- **Server-Side Page Access:** `src/proxy.ts` checks the signed-in role on every page request (`src/lib/access.ts`); Members is limited to organization admins. API routes keep their own write checks.
- **Shared Rate Limits:** Sign-in, sign-up, uploads and other sensitive routes are limited through Postgres (`blackstart_rate_limit_hit`), so limits hold across every server instance and survive restarts.
- **Stored Evidence:** Uploaded EC CSV batches (hashed account rows only) and synced field inspections are saved to Postgres; re-sent inspections are ignored, not duplicated.

---

## Demo Access

Visit [`/login`](https://blackstart-iota.vercel.app/login) and click **Fill Demo Executive Credentials** (or **Instant Demo Sign In**) to enter the sandbox as the pre-seeded executive user (`ceo@meralco-blackstart.ph`), or provision a scoped operator role via [`/signup`](https://blackstart-iota.vercel.app/signup).

