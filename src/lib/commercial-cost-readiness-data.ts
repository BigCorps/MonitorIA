import "server-only";
import { commercialPreviewEnabled } from "@/src/billing/commercial-preview-gates";

import { createAdminClient } from "@/src/lib/supabase/admin";
import { costRow, commercialCostMonth, summarizeCommercialCosts, type CostRow } from "@/src/billing/commercial-cost-readiness";
import { requireInternalOperator } from "@/src/lib/internal-operator";

export async function loadCommercialCostReadiness(month: string) {
  await requireInternalOperator();
  if (!commercialPreviewEnabled() || commercialCostMonth(month) !== month) throw new Error("commercial_preview_disabled");
  const db = createAdminClient();
  const rows: CostRow[] = [];
  const fields = "camera_id,camera_name,organization_id,organization_name,usage_month,production_ai_cost_usd,experimental_ai_cost_usd,projected_30d_ai_cost_brl_cents,total_model_calls,actual_paid_revenue_cents,observation_hours,data_quality_status,routing_telemetry_available";
  let expected: number | null = null;
  // Reject partial reads rather than extrapolate platform totals from a truncated result.
  for (let offset = 0; offset < 5000; offset += 200) {
    const result = await db.from("ai_camera_monthly_cost_report_internal")
      .select(fields, { count: "exact" }).eq("usage_month", month)
      .order("camera_id", { ascending: true }).range(offset, offset + 199);
    if (result.error || result.count === null || (expected !== null && result.count !== expected)) throw new Error("commercial_cost_unavailable");
    expected = result.count;
    rows.push(...costRow.array().parse(result.data ?? []));
    if (rows.length === expected) break;
    if (!result.data?.length || rows.length > expected) throw new Error("commercial_cost_incomplete");
  }
  if (rows.length !== expected) throw new Error("commercial_cost_incomplete");
  rows.sort((a,b) => a.organization_name.localeCompare(b.organization_name,"pt-BR") || a.camera_name.localeCompare(b.camera_name,"pt-BR"));
  return { rows, summary: summarizeCommercialCosts(rows) };
}
