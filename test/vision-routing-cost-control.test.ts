import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveVisionRouteExecution } from "../src/vision/plans";

test("padrão e VIP OpenAI usam Luna no mesmo plano Intensive", () => {
  const previousBalanced = process.env.VISION_MODEL_BALANCED;
  const previousDetailed = process.env.VISION_MODEL_DETAILED;

  process.env.VISION_MODEL_BALANCED = "balanced-cost-probe";
  process.env.VISION_MODEL_DETAILED = "detailed-cost-probe";

  try {
    const balanced = resolveVisionRouteExecution(
      "intensive",
      "balanced",
    );
    const strong = resolveVisionRouteExecution(
      "intensive",
      "strong",
    );

    assert.equal(balanced.model, "gpt-6-luna");
    assert.equal(strong.model, "gpt-6-luna");
    assert.equal(balanced.verifierModel, "gpt-6-luna");
    assert.equal(strong.verifierModel, "gpt-6-luna");

    const vipBalanced = resolveVisionRouteExecution(
      "intensive",
      "balanced",
      "vip",
    );
    const vipStrong = resolveVisionRouteExecution(
      "intensive",
      "strong",
      "vip",
    );
    assert.equal(vipBalanced.model, "gpt-6-luna");
    assert.equal(vipStrong.model, "gpt-6-luna");
    assert.equal(vipBalanced.verifierModel, "gpt-6-luna");
    assert.equal(vipStrong.verifierModel, "gpt-6-luna");
  } finally {
    if (previousBalanced === undefined) {
      delete process.env.VISION_MODEL_BALANCED;
    } else {
      process.env.VISION_MODEL_BALANCED = previousBalanced;
    }

    if (previousDetailed === undefined) {
      delete process.env.VISION_MODEL_DETAILED;
    } else {
      process.env.VISION_MODEL_DETAILED = previousDetailed;
    }
  }
});

test("migração da Fase 9 limita verificações e corrige a telemetria", async () => {
  const sql = await readFile(
    new URL(
      "../supabase/migrations/20260807173000_phase9_cost_control.sql",
      import.meta.url,
    ),
    "utf8",
  );

  assert.match(sql, /reserve_monitoria_analysis_verification/);
  assert.match(sql, /maximum_escalation_percent/);
  assert.match(sql, /analysis_verification_reservations/);
  assert.match(sql, /sync_monitoria_daily_escalation_metrics/);
  assert.match(sql, /refresh_monitoria_ai_usage_rollups/);
});

test("economic routing preserves the available temporal budget of balanced and detailed plans", () => {
  assert.equal(resolveVisionRouteExecution("basic", "economic").maximumFrames, 3);
  assert.equal(resolveVisionRouteExecution("standard", "economic").maximumFrames, 3);
  assert.equal(resolveVisionRouteExecution("intensive", "economic").maximumFrames, 4);
  assert.equal(resolveVisionRouteExecution("intensive", "deterministic").maximumFrames, 0);
});
