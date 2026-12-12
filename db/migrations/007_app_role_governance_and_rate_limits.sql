-- Blackstart migration 007: restricted application role, governance tables and shared rate limits.
--
-- Idempotent: safe on a fresh database (Docker init) and on the hosted Supabase database,
-- where some of these objects may already exist.
--
-- 1. Application role. The web app logs in with the database owner's credentials, which on
--    hosted Postgres (Supabase) can bypass row-level security. Every pooled connection now
--    switches to blackstart_app (see apps/web/src/lib/db.ts), a role that cannot bypass RLS,
--    so tenant isolation is enforced by the database and not only by each query's WHERE clause.
-- 2. macro_stress_runs and tranche_gate_decisions, which the app writes to but which no earlier
--    migration created.
-- 3. rate_limit_counters plus blackstart_rate_limit_hit(), so rate limits are shared by every
--    server instance instead of living in each instance's memory.

-- 1. Application role ------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blackstart_app') THEN
    CREATE ROLE blackstart_app NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

-- Let the login role switch into blackstart_app.
GRANT blackstart_app TO CURRENT_USER;

-- On a reused (pooled) connection, a transaction-local claim reads back as '' rather than NULL
-- once its transaction ends, and ''::jsonb raises an error. Once queries run under a role that is
-- subject to RLS, every policy evaluates this function, so treat '' as "no claim".
CREATE OR REPLACE FUNCTION public.jwt_organization_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'organization_id',
    ''
  )::uuid;
$$;

GRANT USAGE ON SCHEMA public TO blackstart_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO blackstart_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO blackstart_app;
GRANT EXECUTE ON FUNCTION public.jwt_organization_id() TO blackstart_app;

-- The audit log is append-only for the app.
REVOKE UPDATE, DELETE ON public.security_audit_logs FROM blackstart_app;

-- 2. Governance tables -----------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.macro_stress_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  -- Inputs exactly as validated by MacroStressRequestSchema.
  params jsonb NOT NULL,
  safe_capex_ceiling_php numeric(18, 2) NOT NULL,
  capex_p10_php numeric(18, 2) NOT NULL,
  capex_p50_php numeric(18, 2) NOT NULL,
  capex_p90_php numeric(18, 2) NOT NULL,
  grid_alert_status text NOT NULL,
  pax_silica_draw_mw numeric(10, 2) NOT NULL,
  ilp_dispatch_advisory_mw numeric(10, 2) NOT NULL,
  engine_source text NOT NULL,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tranche_gate_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Groups the rows written by one "record evaluation" action.
  evaluation_id uuid NOT NULL,
  ec_code text NOT NULL,
  tranche_number integer NOT NULL CHECK (tranche_number BETWEEN 1 AND 9),
  milestone_name text NOT NULL,
  allocated_php numeric(18, 2) NOT NULL CHECK (allocated_php >= 0),
  data_confidence_score numeric(5, 2) NOT NULL,
  rolling_dsl_pct numeric(6, 3) NOT NULL,
  target_dsl_pct numeric(6, 3) NOT NULL,
  collection_efficiency_pct numeric(5, 2) NOT NULL,
  gate_status text NOT NULL CHECK (gate_status IN ('RELEASED', 'GATE_LOCKED')),
  reasons text[] NOT NULL DEFAULT '{}',
  scenario text NOT NULL CHECK (scenario IN ('LIVE', 'SIMULATED')),
  scenario_note text,
  decided_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_macro_runs_org ON public.macro_stress_runs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gate_decisions_org ON public.tranche_gate_decisions (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gate_decisions_eval ON public.tranche_gate_decisions (evaluation_id);

ALTER TABLE public.macro_stress_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.macro_stress_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tranche_gate_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tranche_gate_decisions FORCE ROW LEVEL SECURITY;

-- Read and append within the tenant only. No UPDATE or DELETE policies: append-only.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'macro_stress_runs' AND policyname = 'macro_stress_runs_select'
  ) THEN
    CREATE POLICY macro_stress_runs_select ON public.macro_stress_runs
      FOR SELECT USING (organization_id = public.jwt_organization_id());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'macro_stress_runs' AND policyname = 'macro_stress_runs_insert'
  ) THEN
    CREATE POLICY macro_stress_runs_insert ON public.macro_stress_runs
      FOR INSERT WITH CHECK (organization_id = public.jwt_organization_id());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'tranche_gate_decisions' AND policyname = 'tranche_gate_decisions_select'
  ) THEN
    CREATE POLICY tranche_gate_decisions_select ON public.tranche_gate_decisions
      FOR SELECT USING (organization_id = public.jwt_organization_id());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'tranche_gate_decisions' AND policyname = 'tranche_gate_decisions_insert'
  ) THEN
    CREATE POLICY tranche_gate_decisions_insert ON public.tranche_gate_decisions
      FOR INSERT WITH CHECK (organization_id = public.jwt_organization_id());
  END IF;
END
$$;

GRANT SELECT, INSERT
  ON public.erc_report_signoffs, public.macro_stress_runs, public.tranche_gate_decisions
  TO blackstart_app;
REVOKE UPDATE, DELETE
  ON public.erc_report_signoffs, public.macro_stress_runs, public.tranche_gate_decisions
  FROM blackstart_app;

-- 3. Shared rate limits ----------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
  -- SHA-256 hex of the limiter key, so no email address or IP is stored in clear text.
  bucket_key char(64) PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL
);

-- No policies: only the SECURITY DEFINER function below touches this table.
ALTER TABLE public.rate_limit_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_counters FROM blackstart_app;
REVOKE ALL ON public.rate_limit_counters FROM PUBLIC;

-- Fixed-window counter: one atomic upsert per hit, safe under concurrent requests.
CREATE OR REPLACE FUNCTION public.blackstart_rate_limit_hit(
  p_bucket_key text,
  p_max_hits integer,
  p_window_seconds integer
)
RETURNS TABLE (allowed boolean, remaining integer, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_window interval := make_interval(secs => GREATEST(p_window_seconds, 1));
  v_hits integer;
  v_start timestamptz;
BEGIN
  IF p_bucket_key !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'bucket key must be a SHA-256 hex digest';
  END IF;

  INSERT INTO public.rate_limit_counters AS c (bucket_key, window_start, hits)
  VALUES (p_bucket_key, clock_timestamp(), 1)
  ON CONFLICT (bucket_key) DO UPDATE
    SET window_start = CASE
          WHEN c.window_start <= clock_timestamp() - v_window THEN clock_timestamp()
          ELSE c.window_start
        END,
        hits = CASE
          WHEN c.window_start <= clock_timestamp() - v_window THEN 1
          ELSE c.hits + 1
        END
  RETURNING c.hits, c.window_start INTO v_hits, v_start;

  -- Occasional cleanup of stale buckets.
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_counters WHERE window_start < clock_timestamp() - interval '1 day';
  END IF;

  allowed := v_hits <= p_max_hits;
  remaining := GREATEST(p_max_hits - v_hits, 0);
  retry_after_seconds := CASE
    WHEN v_hits <= p_max_hits THEN 0
    ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_start + v_window - clock_timestamp())))::integer)
  END;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.blackstart_rate_limit_hit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blackstart_rate_limit_hit(text, integer, integer) TO blackstart_app;

-- Supabase exposes the public schema through its Data API roles. Keep the new objects private.
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON public.rate_limit_counters FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON public.macro_stress_runs FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON public.tranche_gate_decisions FROM %I', api_role);
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.blackstart_rate_limit_hit(text, integer, integer) FROM %I',
        api_role
      );
    END IF;
  END LOOP;
END
$$;
