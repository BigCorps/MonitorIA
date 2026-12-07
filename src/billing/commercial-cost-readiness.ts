import { z } from "zod";

const amount = z.union([z.number(), z.string().min(1)])
  .transform(Number).pipe(z.number().finite().nonnegative());
const count = amount.pipe(z.number().int().safe());
const cents = count;
export const costRow = z.object({
  camera_id: z.string().uuid(), camera_name: z.string(),
  organization_id: z.string().uuid(), organization_name: z.string(),
  usage_month: z.string(),
  production_ai_cost_usd: amount.nullable(),
  experimental_ai_cost_usd: amount.nullable(),
  projected_30d_ai_cost_brl_cents: cents.nullable(),
  total_model_calls: count,
  actual_paid_revenue_cents: cents.nullable(),
  observation_hours: amount,
  data_quality_status: z.string(),
  routing_telemetry_available: z.boolean(),
});
export type CostRow = z.infer<typeof costRow>;

export function commercialCostMonth(value: unknown, now = new Date()) {
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit",
  }).formatToParts(now);
  const current = local.find(p => p.type === "year")?.value + "-" +
    local.find(p => p.type === "month")?.value + "-01";
  return typeof value === "string" && /^20\d{2}-(0[1-9]|1[0-2])-01$/.test(value) && value <= current ? value : current;
}

export function summarizeCommercialCosts(rows: CostRow[]) {
  const unique = new Set(rows.map(row => row.camera_id));
  if (unique.size !== rows.length || new Set(rows.map(row => row.usage_month)).size > 1) throw new Error("incompatible_cost_rows");
  const measured = rows.filter(row => row.production_ai_cost_usd !== null);
  const experimental = rows.filter(row => row.experimental_ai_cost_usd !== null);
  const projected = rows.filter(row => row.projected_30d_ai_cost_brl_cents !== null);
  const positiveRevenue = rows.filter(row => (row.actual_paid_revenue_cents ?? 0) > 0);
  return {
    cameras: rows.length,
    observedCameras: measured.length,
    estimatedProductionUsd: measured.length ? measured.reduce((sum,row) => sum + row.production_ai_cost_usd!,0) : null,
    estimatedExperimentalUsd: experimental.length ? experimental.reduce((sum,row) => sum + row.experimental_ai_cost_usd!,0) : null,
    projectedCameras: projected.length,
    projectedCents: projected.length ? projected.reduce((sum,row) => sum + row.projected_30d_ai_cost_brl_cents!,0) : null,
    calls: rows.reduce((sum,row) => sum + row.total_model_calls,0),
    camerasWithAttributedReceipts: positiveRevenue.length,
    qualityWarnings: rows.filter(row => row.data_quality_status !== "healthy").length,
    // Legacy model routing is not evidence of Inference fallback.
    completeMargin: null,
    inferenceReduction: null,
  };
}
