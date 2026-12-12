import { randomUUID } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { z } from "zod";
import { beginTransaction, isDatabaseConfigured, withDbClient } from "@/lib/db";
import {
  MacroStressRequestSchema,
  type MacroStressRequest,
  type MacroStressResponse,
} from "@/lib/schemas";
import type { EvaluatedTranche } from "@/lib/tranche-evaluation";

export interface MacroRunRecord {
  id: string;
  organizationId: string;
  label: string;
  params: MacroStressRequest;
  safeCapexCeilingPhp: number;
  capexP10Php: number;
  capexP50Php: number;
  capexP90Php: number;
  gridAlertStatus: string;
  paxSilicaDrawMw: number;
  ilpDispatchAdvisoryMw: number;
  engineSource: string;
  createdBy: string | null;
  createdByName: string;
  createdAt: string;
}

export interface GateDecisionRow {
  id: string;
  evaluationId: string;
  ecCode: string;
  trancheNumber: number;
  milestoneName: string;
  allocatedPhp: number;
  dataConfidenceScore: number;
  rollingDslPct: number;
  targetDslPct: number;
  collectionEfficiencyPct: number;
  gateStatus: "RELEASED" | "GATE_LOCKED";
  reasons: string[];
  scenario: "LIVE" | "SIMULATED";
  scenarioNote: string | null;
  decidedBy: string | null;
  decidedByName: string;
  createdAt: string;
}

export interface GateEvaluationRecord {
  evaluationId: string;
  organizationId: string;
  scenario: "LIVE" | "SIMULATED";
  scenarioNote: string | null;
  decidedBy: string | null;
  decidedByName: string;
  createdAt: string;
  releasedCount: number;
  lockedCount: number;
  releasedPhp: number;
  lockedPhp: number;
  rows: GateDecisionRow[];
}

const NumericFieldSchema = z.union([z.number(), z.string()]).transform((val) => {
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num)) {
    throw new Error(`Expected finite numeric value, received "${String(val)}".`);
  }
  return num;
});

const OrgIdSchema = z.uuid();

const DbMacroRunRowSchema = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  label: z.string(),
  params: MacroStressRequestSchema,
  safe_capex_ceiling_php: NumericFieldSchema,
  capex_p10_php: NumericFieldSchema,
  capex_p50_php: NumericFieldSchema,
  capex_p90_php: NumericFieldSchema,
  grid_alert_status: z.string(),
  pax_silica_draw_mw: NumericFieldSchema,
  ilp_dispatch_advisory_mw: NumericFieldSchema,
  engine_source: z.string(),
  created_by: z.uuid().nullable(),
  created_by_name: z.string(),
  created_at: z.union([z.date(), z.string()]),
});

const DbGateDecisionRowSchema = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  evaluation_id: z.uuid(),
  ec_code: z.string(),
  tranche_number: z.number().int(),
  milestone_name: z.string(),
  allocated_php: NumericFieldSchema,
  data_confidence_score: NumericFieldSchema,
  rolling_dsl_pct: NumericFieldSchema,
  target_dsl_pct: NumericFieldSchema,
  collection_efficiency_pct: NumericFieldSchema,
  gate_status: z.enum(["RELEASED", "GATE_LOCKED"]),
  reasons: z.array(z.string()),
  scenario: z.enum(["LIVE", "SIMULATED"]),
  scenario_note: z.string().nullable(),
  decided_by: z.uuid().nullable(),
  decided_by_name: z.string(),
  created_at: z.union([z.date(), z.string()]),
});

const globalForGovernance = globalThis as typeof globalThis & {
  __blackstartMacroRunsStore?: Map<string, MacroRunRecord[]>;
  __blackstartGateEvaluationsStore?: Map<string, GateEvaluationRecord[]>;
};

function getInMemoryMacroRunsStore(): Map<string, MacroRunRecord[]> {
  if (globalForGovernance.__blackstartMacroRunsStore === undefined) {
    globalForGovernance.__blackstartMacroRunsStore = new Map<string, MacroRunRecord[]>();
  }
  return globalForGovernance.__blackstartMacroRunsStore;
}

function getInMemoryGateEvaluationsStore(): Map<string, GateEvaluationRecord[]> {
  if (globalForGovernance.__blackstartGateEvaluationsStore === undefined) {
    globalForGovernance.__blackstartGateEvaluationsStore = new Map<
      string,
      GateEvaluationRecord[]
    >();
  }
  return globalForGovernance.__blackstartGateEvaluationsStore;
}

function formatIsoTimestamp(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function mapDbMacroRun(raw: QueryResultRow): MacroRunRecord {
  const row = DbMacroRunRowSchema.parse(raw);
  return {
    id: row.id,
    organizationId: row.organization_id,
    label: row.label,
    params: row.params,
    safeCapexCeilingPhp: row.safe_capex_ceiling_php,
    capexP10Php: row.capex_p10_php,
    capexP50Php: row.capex_p50_php,
    capexP90Php: row.capex_p90_php,
    gridAlertStatus: row.grid_alert_status,
    paxSilicaDrawMw: row.pax_silica_draw_mw,
    ilpDispatchAdvisoryMw: row.ilp_dispatch_advisory_mw,
    engineSource: row.engine_source,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: formatIsoTimestamp(row.created_at),
  };
}

function groupGateDecisionRows(
  organizationId: string,
  rows: GateDecisionRow[],
): GateEvaluationRecord[] {
  const groups = new Map<string, GateDecisionRow[]>();
  for (const row of rows) {
    const existing = groups.get(row.evaluationId) ?? [];
    existing.push(row);
    groups.set(row.evaluationId, existing);
  }

  const evaluations: GateEvaluationRecord[] = [];
  for (const [evaluationId, groupRows] of groups.entries()) {
    const first = groupRows[0];
    if (first === undefined) {
      continue;
    }

    let releasedCount = 0;
    let lockedCount = 0;
    let releasedPhp = 0;
    let lockedPhp = 0;
    for (const item of groupRows) {
      if (item.gateStatus === "RELEASED") {
        releasedCount += 1;
        releasedPhp += item.allocatedPhp;
      } else {
        lockedCount += 1;
        lockedPhp += item.allocatedPhp;
      }
    }

    evaluations.push({
      evaluationId,
      organizationId,
      scenario: first.scenario,
      scenarioNote: first.scenarioNote,
      decidedBy: first.decidedBy,
      decidedByName: first.decidedByName,
      createdAt: first.createdAt,
      releasedCount,
      lockedCount,
      releasedPhp,
      lockedPhp,
      rows: groupRows,
    });
  }

  evaluations.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return evaluations;
}

async function withTenantTransaction<T>(
  organizationId: string,
  fn: (client: PoolClient, validOrgId: string) => Promise<T>,
): Promise<T> {
  const validOrgId = OrgIdSchema.parse(organizationId);
  return withDbClient(async (client) => {
    try {
      await beginTransaction(client);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ organization_id: validOrgId }),
      ]);
      const result = await fn(client, validOrgId);
      await client.query("COMMIT");
      return result;
    } catch (error: unknown) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve primary error
      }
      throw error;
    }
  });
}

async function resolveExistingActorId(
  client: PoolClient,
  actorUserId: string | null,
): Promise<string | null> {
  if (actorUserId === null) {
    return null;
  }
  const parsedId = OrgIdSchema.safeParse(actorUserId);
  if (!parsedId.success) {
    return null;
  }
  const result = await client.query<QueryResultRow>(
    "SELECT id FROM public.users WHERE id = $1 LIMIT 1",
    [parsedId.data],
  );
  return result.rows.length > 0 ? parsedId.data : null;
}

/**
 * List saved Monte Carlo macro stress scenario runs for the caller's tenant.
 */
export async function listMacroRuns(
  organizationId: string,
  limit = 20,
): Promise<MacroRunRecord[]> {
  const validOrgId = OrgIdSchema.parse(organizationId);
  const clampedLimit = Math.min(Math.max(1, limit), 50);

  if (!isDatabaseConfigured()) {
    const entries = getInMemoryMacroRunsStore().get(validOrgId) ?? [];
    return entries.slice(0, clampedLimit);
  }

  return withTenantTransaction(validOrgId, async (client, orgId) => {
    const result = await client.query<QueryResultRow>(
      `SELECT id, organization_id, label, params, safe_capex_ceiling_php,
              capex_p10_php, capex_p50_php, capex_p90_php,
              grid_alert_status, pax_silica_draw_mw, ilp_dispatch_advisory_mw,
              engine_source, created_by, created_by_name, created_at
         FROM public.macro_stress_runs
        WHERE organization_id = $1
        ORDER BY created_at DESC
        LIMIT $2`,
      [orgId, clampedLimit],
    );
    return result.rows.map(mapDbMacroRun);
  });
}

/**
 * Persist a named Monte Carlo macro stress scenario run in the tenant ledger.
 */
export async function createMacroRun(input: {
  organizationId: string;
  label: string;
  params: MacroStressRequest;
  result: MacroStressResponse;
  createdBy: string | null;
  createdByName: string;
}): Promise<MacroRunRecord> {
  const validOrgId = OrgIdSchema.parse(input.organizationId);
  const trimmedLabel = input.label.trim().slice(0, 80);
  const engineSource = input.result.engine_source ?? "typescript-monte-carlo";

  if (!isDatabaseConfigured()) {
    const record: MacroRunRecord = {
      id: randomUUID(),
      organizationId: validOrgId,
      label: trimmedLabel,
      params: input.params,
      safeCapexCeilingPhp: input.result.safe_capex_ceiling_php,
      capexP10Php: input.result.capex_p10_php,
      capexP50Php: input.result.capex_p50_php,
      capexP90Php: input.result.capex_p90_php,
      gridAlertStatus: input.result.grid_alert_status,
      paxSilicaDrawMw: input.result.pax_silica_draw_mw,
      ilpDispatchAdvisoryMw: input.result.ilp_dispatch_advisory_mw,
      engineSource,
      createdBy: input.createdBy,
      createdByName: input.createdByName,
      createdAt: new Date().toISOString(),
    };
    const store = getInMemoryMacroRunsStore();
    const existing = store.get(validOrgId) ?? [];
    store.set(validOrgId, [record, ...existing]);
    return record;
  }

  return withTenantTransaction(validOrgId, async (client, orgId) => {
    const actorId = await resolveExistingActorId(client, input.createdBy);
    const inserted = await client.query<QueryResultRow>(
      `INSERT INTO public.macro_stress_runs (
         organization_id, label, params, safe_capex_ceiling_php,
         capex_p10_php, capex_p50_php, capex_p90_php,
         grid_alert_status, pax_silica_draw_mw, ilp_dispatch_advisory_mw,
         engine_source, created_by, created_by_name
       )
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id, organization_id, label, params, safe_capex_ceiling_php,
                 capex_p10_php, capex_p50_php, capex_p90_php,
                 grid_alert_status, pax_silica_draw_mw, ilp_dispatch_advisory_mw,
                 engine_source, created_by, created_by_name, created_at`,
      [
        orgId,
        trimmedLabel,
        JSON.stringify(input.params),
        input.result.safe_capex_ceiling_php,
        input.result.capex_p10_php,
        input.result.capex_p50_php,
        input.result.capex_p90_php,
        input.result.grid_alert_status,
        input.result.pax_silica_draw_mw,
        input.result.ilp_dispatch_advisory_mw,
        engineSource,
        actorId,
        input.createdByName,
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) {
      throw new Error("Database failed to return created macro stress run.");
    }
    return mapDbMacroRun(row);
  });
}

/**
 * List grouped tranche gate evaluations (most recent first) for the caller's tenant.
 */
export async function listGateEvaluations(
  organizationId: string,
  limit = 15,
): Promise<GateEvaluationRecord[]> {
  const validOrgId = OrgIdSchema.parse(organizationId);
  const clampedLimit = Math.min(Math.max(1, limit), 50);

  if (!isDatabaseConfigured()) {
    const entries = getInMemoryGateEvaluationsStore().get(validOrgId) ?? [];
    return entries.slice(0, clampedLimit);
  }

  return withTenantTransaction(validOrgId, async (client, orgId) => {
    const evalIdsResult = await client.query<QueryResultRow>(
      `SELECT evaluation_id
         FROM public.tranche_gate_decisions
        WHERE organization_id = $1
        GROUP BY evaluation_id
        ORDER BY MAX(created_at) DESC
        LIMIT $2`,
      [orgId, clampedLimit],
    );

    const evaluationIds = evalIdsResult.rows
      .map((row) => z.object({ evaluation_id: z.uuid() }).parse(row).evaluation_id);

    if (evaluationIds.length === 0) {
      return [];
    }

    const rowsResult = await client.query<QueryResultRow>(
      `SELECT id, organization_id, evaluation_id, ec_code, tranche_number,
              milestone_name, allocated_php, data_confidence_score,
              rolling_dsl_pct, target_dsl_pct, collection_efficiency_pct,
              gate_status, reasons, scenario, scenario_note,
              decided_by, decided_by_name, created_at
         FROM public.tranche_gate_decisions
        WHERE organization_id = $1
          AND evaluation_id = ANY($2::uuid[])
        ORDER BY created_at DESC, ec_code ASC, tranche_number ASC`,
      [orgId, evaluationIds],
    );

    const mappedRows: GateDecisionRow[] = rowsResult.rows.map((raw) => {
      const parsed = DbGateDecisionRowSchema.parse(raw);
      return {
        id: parsed.id,
        evaluationId: parsed.evaluation_id,
        ecCode: parsed.ec_code,
        trancheNumber: parsed.tranche_number,
        milestoneName: parsed.milestone_name,
        allocatedPhp: parsed.allocated_php,
        dataConfidenceScore: parsed.data_confidence_score,
        rollingDslPct: parsed.rolling_dsl_pct,
        targetDslPct: parsed.target_dsl_pct,
        collectionEfficiencyPct: parsed.collection_efficiency_pct,
        gateStatus: parsed.gate_status,
        reasons: parsed.reasons,
        scenario: parsed.scenario,
        scenarioNote: parsed.scenario_note,
        decidedBy: parsed.decided_by,
        decidedByName: parsed.decided_by_name,
        createdAt: formatIsoTimestamp(parsed.created_at),
      };
    });

    return groupGateDecisionRows(orgId, mappedRows);
  });
}

/**
 * Record an immutable snapshot of all evaluated tranche gate decisions under one evaluation ID.
 */
export async function recordGateEvaluation(input: {
  organizationId: string;
  tranches: ReadonlyArray<EvaluatedTranche>;
  scenario: "LIVE" | "SIMULATED";
  scenarioNote: string | null;
  decidedBy: string | null;
  decidedByName: string;
}): Promise<GateEvaluationRecord> {
  const validOrgId = OrgIdSchema.parse(input.organizationId);
  const evaluationId = randomUUID();
  const normalizedNote =
    input.scenarioNote !== null && input.scenarioNote.trim().length > 0
      ? input.scenarioNote.trim().slice(0, 240)
      : null;

  if (!isDatabaseConfigured()) {
    const createdAt = new Date().toISOString();
    const rows: GateDecisionRow[] = input.tranches.map((tranche) => ({
      id: randomUUID(),
      evaluationId,
      ecCode: tranche.ecCode,
      trancheNumber: tranche.trancheNumber,
      milestoneName: tranche.milestoneName,
      allocatedPhp: tranche.allocatedPhp,
      dataConfidenceScore: tranche.effectiveConfidence,
      rollingDslPct: tranche.rolling3MoDslPct,
      targetDslPct: tranche.targetDslPct,
      collectionEfficiencyPct: tranche.effectiveCollection,
      gateStatus: tranche.gate.status,
      reasons: tranche.gate.reasons,
      scenario: input.scenario,
      scenarioNote: normalizedNote,
      decidedBy: input.decidedBy,
      decidedByName: input.decidedByName,
      createdAt,
    }));

    const evaluation = groupGateDecisionRows(validOrgId, rows)[0];
    if (evaluation === undefined) {
      throw new Error("Cannot record an empty tranche gate evaluation.");
    }
    const store = getInMemoryGateEvaluationsStore();
    const existing = store.get(validOrgId) ?? [];
    store.set(validOrgId, [evaluation, ...existing]);
    return evaluation;
  }

  return withTenantTransaction(validOrgId, async (client, orgId) => {
    if (input.tranches.length === 0) {
      throw new Error("Cannot record an empty tranche gate evaluation.");
    }
    const actorId = await resolveExistingActorId(client, input.decidedBy);
    const insertedRows: GateDecisionRow[] = [];

    for (const tranche of input.tranches) {
      const result = await client.query<QueryResultRow>(
        `INSERT INTO public.tranche_gate_decisions (
           organization_id, evaluation_id, ec_code, tranche_number,
           milestone_name, allocated_php, data_confidence_score,
           rolling_dsl_pct, target_dsl_pct, collection_efficiency_pct,
           gate_status, reasons, scenario, scenario_note,
           decided_by, decided_by_name
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::text[], $13, $14, $15, $16)
         RETURNING id, organization_id, evaluation_id, ec_code, tranche_number,
                   milestone_name, allocated_php, data_confidence_score,
                   rolling_dsl_pct, target_dsl_pct, collection_efficiency_pct,
                   gate_status, reasons, scenario, scenario_note,
                   decided_by, decided_by_name, created_at`,
        [
          orgId,
          evaluationId,
          tranche.ecCode,
          tranche.trancheNumber,
          tranche.milestoneName,
          tranche.allocatedPhp,
          tranche.effectiveConfidence,
          tranche.rolling3MoDslPct,
          tranche.targetDslPct,
          tranche.effectiveCollection,
          tranche.gate.status,
          tranche.gate.reasons,
          input.scenario,
          normalizedNote,
          actorId,
          input.decidedByName,
        ],
      );
      const raw = result.rows[0];
      if (raw !== undefined) {
        const parsed = DbGateDecisionRowSchema.parse(raw);
        insertedRows.push({
          id: parsed.id,
          evaluationId: parsed.evaluation_id,
          ecCode: parsed.ec_code,
          trancheNumber: parsed.tranche_number,
          milestoneName: parsed.milestone_name,
          allocatedPhp: parsed.allocated_php,
          dataConfidenceScore: parsed.data_confidence_score,
          rollingDslPct: parsed.rolling_dsl_pct,
          targetDslPct: parsed.target_dsl_pct,
          collectionEfficiencyPct: parsed.collection_efficiency_pct,
          gateStatus: parsed.gate_status,
          reasons: parsed.reasons,
          scenario: parsed.scenario,
          scenarioNote: parsed.scenario_note,
          decidedBy: parsed.decided_by,
          decidedByName: parsed.decided_by_name,
          createdAt: formatIsoTimestamp(parsed.created_at),
        });
      }
    }

    const evaluation = groupGateDecisionRows(orgId, insertedRows)[0];
    if (evaluation === undefined) {
      throw new Error("Database failed to return recorded tranche gate evaluation.");
    }
    return evaluation;
  });
}
