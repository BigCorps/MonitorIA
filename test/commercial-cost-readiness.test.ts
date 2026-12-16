import assert from "node:assert/strict";
import test from "node:test";
import { commercialCostMonth, costRow, summarizeCommercialCosts } from "../src/billing/commercial-cost-readiness";
const row = costRow.parse({
  camera_id:"00000000-0000-4000-8000-000000000001", camera_name:"Câmera",
  organization_id:"00000000-0000-4000-8000-000000000002",organization_name:"Empresa",
  usage_month:"2026-12-01",production_ai_cost_usd:"1.25",experimental_ai_cost_usd:"0",
  projected_30d_ai_cost_brl_cents: 450,total_model_calls:100,
  actual_paid_revenue_cents:0,observation_hours:10,data_quality_status:"healthy",routing_telemetry_available:false,
});
test("month validation uses Brazil local month, and rejects invalid or future dates", () => {
  const now = new Date("2026-12-01T01:00:00Z");
  assert.equal(commercialCostMonth("2026-13-01",now),"2026-11-01");
  assert.equal(commercialCostMonth("2026-12-01",now),"2026-11-01");
  assert.equal(commercialCostMonth("2026-10-01",now),"2026-10-01");
});
test("missing data stays missing; no margin or Luna reduction is inferred", () => {
  const empty=summarizeCommercialCosts([]);
  assert.equal(empty.projectedCents,null);
  assert.equal(empty.estimatedProductionUsd,null);
  const result=summarizeCommercialCosts([row,{...row,camera_id:"00000000-0000-4000-8000-000000000003",projected_30d_ai_cost_brl_cents:null,actual_paid_revenue_cents:100}]);
  assert.equal(result.estimatedProductionUsd,2.5);
  assert.equal(result.projectedCameras,1);
  assert.equal(result.projectedCents,450);
  assert.equal(result.camerasWithAttributedReceipts,1);
  assert.equal(result.completeMargin,null);
  assert.equal(result.inferenceReduction,null);
  assert.throws(()=>summarizeCommercialCosts([row,row]));
});
