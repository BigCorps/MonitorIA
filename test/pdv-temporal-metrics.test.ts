import test from "node:test";
import assert from "node:assert/strict";
import {aggregateTemporalMetrics} from "../src/pdv-legal/temporal-metrics";
test("reported accounting preserves unknown attempts instead of pricing them as zero", () => {
  const usage = {status: "known", inputTokens: 200, outputTokens: 30, providerCalls: 1, estimatedCostUsd: 0.01};
  const result = aggregateTemporalMetrics([
    {state: "done", attempts: 2, usage_unknown: true, visual: {analysis: {usage}}},
    {state: "pending", attempts: 0, usage_unknown: false, visual: null},
    {state: "exhausted", attempts: 3, usage_unknown: true, visual: null},
  ]);
  assert.equal(result.sessions, 3); assert.equal(result.durableAttempts, 5);
  assert.equal(result.reportedCostUsd, 0.01); assert.equal(result.unknownCostSessions, 2);
  assert.equal(result.costComplete, false); assert.equal(result.reportedInputTokens, 200);
  assert.equal(result.accuracyMeasured, false); assert.equal(result.infrastructureCostIncluded, false);
});
test("unknown provider price remains unknown; explicitly reported zero is valid", () => {
  const row = (cost: unknown) => ({state: "done", attempts: 1, usage_unknown: false, visual: {analysis: {usage: {status: "unknown", estimatedCostUsd: cost}}}});
  assert.equal(aggregateTemporalMetrics([row(null)]).costComplete, false);
  assert.equal(aggregateTemporalMetrics([row(0)]).costComplete, true);
  assert.equal(aggregateTemporalMetrics([row(Infinity)]).reportedCostUsd, 0);
});
