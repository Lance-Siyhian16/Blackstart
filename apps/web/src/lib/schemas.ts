import { z } from "zod";

export const GridAlertStatusSchema = z.enum(["NORMAL", "YELLOW ALERT", "RED ALERT"]);

export const FeederTelemetryInputSchema = z.object({
  feeder_code: z.string().min(1).max(40),
  ec_code: z.string().min(1).max(24),
  erc_cap_pct: z.number().positive().max(30),
  energy_purchased_kwh: z.number().positive(),
  energy_billed_kwh: z.number().nonnegative(),
  avg_voltage_pu: z.number().gt(0).lte(2.0),
  avg_power_factor: z.number().gte(0).lte(1.0),
  transformer_load_pct: z.number().gte(0).lte(200),
  blended_cost_php_kwh: z.number().positive(),
});

export const HashedMeteringRecordSchema = z.object({
  account_hash: z.string().regex(/^[0-9a-f]{64}$/),
  feeder_code: z.string().min(1).max(40),
  billing_period: z.string().min(4).max(32),
  kwh_consumed: z.number().nonnegative(),
  voltage_pu: z.number().gt(0).lte(2.0),
  power_factor: z.number().gte(0).lte(1.0),
});

export const DisaggregatedFeederResultSchema = z.object({
  feeder_code: z.string(),
  ec_code: z.string(),
  total_dsl_pct: z.number().nonnegative(),
  technical_loss_pct: z.number().nonnegative(),
  non_technical_loss_pct: z.number().nonnegative(),
  erc_cap_pct: z.number().positive(),
  excess_loss_pct: z.number().nonnegative(),
  monthly_unrecovered_bleed_php: z.number().nonnegative(),
  isolation_forest_score: z.number(),
  is_anomalous: z.boolean(),
  dominant_driver: z.enum(["TECHNICAL_OVERLOAD", "NON_TECHNICAL_PILFERAGE", "WITHIN_ERC_CAP"]),
});

export const FeederAnalysisResponseSchema = z.object({
  organization_id: z.uuid(),
  posture: z.literal("read-only-air-gapped"),
  data_confidence_score: z.number().min(0).max(100),
  portfolio_dsl_pct: z.number().nonnegative(),
  total_monthly_bleed_php: z.number().nonnegative(),
  tranche_gate_status: z.enum(["ELIGIBLE", "GATE_LOCKED"]),
  tranche_gate_reason: z.string(),
  hashed_account_count: z.number().int().nonnegative(),
  feeders: z.array(DisaggregatedFeederResultSchema),
  sanitized_cell_count: z.number().int().nonnegative().optional(),
  hashed_account_previews: z.array(z.string()).optional(),
  mapped_columns: z.record(z.string(), z.string()).optional(),
  persistence: z
    .object({
      stored: z.boolean(),
      batch_id: z.string().nullable(),
      record_count: z.number().int().nonnegative(),
      skipped_count: z.number().int().nonnegative(),
    })
    .optional(),
  engine_source: z.enum(["fastapi-ml", "ts-fallback"]).optional(),
});

export const MacroStressRequestSchema = z.object({
  fuel_shock_pct: z.number().min(-10).max(80).default(18),
  pax_silica_grid_tap_pct: z.number().min(0).max(100).default(35),
  el_nino_hydro_derating_pct: z.number().min(0).max(45).default(15),
  psa_hedging_coverage_pct: z.number().min(40).max(95).default(75),
  iterations: z.number().int().min(100).max(5000).default(1000),
  seed: z.number().int().default(42),
});

export const MacroMonthPointSchema = z.object({
  month_label: z.string(),
  p10_liquidity_php_b: z.number(),
  p50_liquidity_php_b: z.number(),
  p90_liquidity_php_b: z.number(),
  projected_wesm_php_kwh: z.number(),
  projected_reserve_margin_mw: z.number(),
});

export const MacroStressResponseSchema = z.object({
  posture: z.literal("read-only-air-gapped"),
  timezone: z.literal("Asia/Manila"),
  iterations: z.number().int(),
  safe_capex_ceiling_php: z.number().nonnegative(),
  capex_p10_php: z.number().nonnegative(),
  capex_p50_php: z.number().nonnegative(),
  capex_p90_php: z.number().nonnegative(),
  projected_reserve_margin_mw: z.number(),
  wesm_projected_php_kwh: z.number().nonnegative(),
  pax_silica_draw_mw: z.number().nonnegative(),
  grid_alert_status: GridAlertStatusSchema,
  ilp_dispatch_advisory_mw: z.number().nonnegative(),
  fan_series: z.array(MacroMonthPointSchema),
  engine_source: z.enum(["fastapi-monte-carlo", "ts-fallback"]).optional(),
});

export const FieldInspectionPayloadSchema = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  feeder_code: z.string().min(1).max(40),
  pole_tag: z.string().min(1).max(48),
  anomaly_category: z.enum([
    "METER_BYPASS",
    "TAP_LINE_PILFERAGE",
    "TRANSFORMER_OVERLOAD",
    "VEGETATION_FAULT",
  ]),
  latitude: z.number().min(4).max(22),
  longitude: z.number().min(116).max(128),
  notes: z.string().max(400),
  // ISO 8601 with Z or an offset, so it always fits the timestamptz column it is saved to.
  captured_at: z.iso.datetime({ offset: true }),
});

export const HardenedPasswordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters.")
  .max(128)
  .regex(/[A-Z]/, "Password must include an uppercase letter.")
  .regex(/[a-z]/, "Password must include a lowercase letter.")
  .regex(/[0-9]/, "Password must include a number.")
  .regex(/[^A-Za-z0-9]/, "Password must include a symbol.");

export type GridAlertStatus = z.infer<typeof GridAlertStatusSchema>;
export type FeederTelemetryInput = z.infer<typeof FeederTelemetryInputSchema>;
export type HashedMeteringRecord = z.infer<typeof HashedMeteringRecordSchema>;
export type DisaggregatedFeederResult = z.infer<typeof DisaggregatedFeederResultSchema>;
export type FeederAnalysisResponse = z.infer<typeof FeederAnalysisResponseSchema>;
export type MacroStressRequest = z.infer<typeof MacroStressRequestSchema>;
export type MacroMonthPoint = z.infer<typeof MacroMonthPointSchema>;
export type MacroStressResponse = z.infer<typeof MacroStressResponseSchema>;
export type FieldInspectionPayload = z.infer<typeof FieldInspectionPayloadSchema>;
