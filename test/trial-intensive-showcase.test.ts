import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { assessPreflightComplexity } from "../src/vision/complexity-router.js";
import { getVisionPlan, resolveVisionRouteExecution } from "../src/vision/plans.js";
import type { AnalyzeEventInput } from "../src/vision/types.js";

function input(trialRunId: string | null, disposition: "none" | "ignore" = "none"): AnalyzeEventInput {
  return {
    organizationId: "11111111-1111-4111-8111-111111111111",
    eventId: "event-test",
    startedAt: "2026-11-23T19:00:00Z",
    endedAt: "2026-11-23T19:00:15Z",
    trialRunId,
    profile: {
      intelligence: {
        mode: "auto",
        sceneDensity: "normal",
        strongThreshold: 65,
        complexityRoutingEnabled: true,
      },
    },
    localMetrics: {
      peakMotionPercent: 1,
      durationSeconds: 15,
      deterministicDisposition: disposition,
    },
    frames: [{
      label: "peak",
      imageUrl: "https://example.invalid/test.jpg",
      capturedAt: "2026-11-23T19:00:07Z",
    }],
  } as unknown as AnalyzeEventInput;
}

test("trial intensivo usa rota strong mesmo em cena rotineira", () => {
  const decision = assessPreflightComplexity(input("ae633a3e-2090-4a70-9724-7094400a0074"), "intensive");
  assert.equal(decision.selectedRoute, "strong");
  assert.ok(decision.reasons.some(r => r.code === "trial_intensive_showcase"));
  const execution = resolveVisionRouteExecution("intensive", decision.selectedRoute);
  assert.equal(execution.mode, "detailed");
  assert.equal(execution.maximumFrames, 4);
  assert.equal(execution.detail, "high");
});

test("planos pagos não são forçados para forte", () => {
  const decision = assessPreflightComplexity(input(null), "intensive");
  assert.equal(decision.selectedRoute, "economic");
});

test("exclusão determinística não dispara cobrança de API mesmo no teste", () => {
  const decision = assessPreflightComplexity(input("11111111-1111-4111-8111-111111111111","ignore"), "intensive");
  assert.equal(decision.selectedRoute, "deterministic");
});

test("plano Econômico pago aceita três quadros na chamada principal", () => {
  const decision = assessPreflightComplexity(input(null), "basic");
  const execution = resolveVisionRouteExecution("basic", decision.selectedRoute);
  assert.equal(execution.maximumFrames, 3);
  assert.equal(execution.route, "economic");
  assert.equal(execution.verifierModel, null);
  assert.equal(getVisionPlan("basic").maximumFrames, 3);
});

test("Intensivo mantém limite de 4 frames", () => {
  assert.equal(getVisionPlan("intensive").maximumFrames, 4);
});

test("backend prepara teste self-service sempre intensivo", async () => {
  const contents = await readFile(
    new URL("../app/dashboard/trial/actions.ts", import.meta.url),"utf8");
  assert.match(contents, /p_plan_code:\s*"intensive"/);
  assert.doesNotMatch(contents, /p_plan_code:\s*parsed\.data\.planCode/);
});

test("checkout de clientes continua separado dos trials", async () => {
  const contents = await readFile(
    new URL("../src/vision/complexity-router.ts", import.meta.url),"utf8");
  assert.match(contents, /Boolean\(input\.trialRunId\) && planCode === "intensive"/);
});

test("contexto de trial é obtido do job do servidor", async () => {
  const contents = await readFile(
    new URL("../src/lib/event-processor-v2.ts", import.meta.url),"utf8");
  assert.match(contents, /select\("status,last_error,trial_run_id"\)/);
  assert.match(contents, /trialRunId:\s*committedJob\?\.trial_run_id/);
});
