import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  pickTrialActivitySamples,
  TRIAL_ACTIVITY_MAX_CARDS,
  TRIAL_ACTIVITY_MIN_GAP_MS,
} from "../src/lib/trial-activity.js";

const at = (minute: number) =>
  new Date(Date.parse("2026-11-24T10:00:00Z") + minute * 60_000).toISOString();
function job(id: number, minute: number, motion: unknown = 10) {
  return {
    id: `job-${id}`,
    started_at: at(minute),
    created_at: at(minute + 1),
    local_metrics: { peakMotionPercent: motion },
  };
}

test("seleciona amostras reais de movimento com intervalo mínimo", () => {
  const chosen = pickTrialActivitySamples([
    job(1, 20), job(2, 50), job(3, 51), job(4, 80),
    job(5, 90), job(6, 120), job(7, 150), job(8, 180),
    job(9, 210), job(10, 240),
  ]);
  assert.equal(chosen.length, TRIAL_ACTIVITY_MAX_CARDS);
  assert.equal(chosen[0]!.id, "job-10");
  for(let i = 1; i < chosen.length; i++) {
    const delta = Date.parse(chosen[i-1]!.started_at!) - Date.parse(chosen[i]!.started_at!);
    assert.ok(delta >= TRIAL_ACTIVITY_MIN_GAP_MS);
  }
});

test("não mostra imagens se não houver movimento real ou data válida", () => {
  assert.deepEqual(pickTrialActivitySamples([
    job(1, 0, 0),
    job(2, 20, 3.9),
    job(3, 30, NaN),
    { ...job(4, 40), started_at: "invalid" },
  ]), []);
});

test("é limitado e não altera os registros originais", () => {
  const input = [job(1, 0), job(2, 30)];
  const snapshot = JSON.stringify(input);
  assert.equal(pickTrialActivitySamples(input, 1).length, 1);
  assert.equal(JSON.stringify(input), snapshot);
});

test("lista os frames somente via sessão RLS do próprio cliente e seu trial", async () => {
  const s = await readFile(
    new URL("../app/dashboard/trial/standard-trial-events.tsx", import.meta.url), "utf8",
  );
  assert.match(s, /const supabase = await createClient\(\)/);
  assert.match(s, /organizationId === "85cae213-d3eb-4e91-abea-b6db7be4f866"/);
  assert.match(s, /\.from\("analysis_jobs"\)/);
  assert.match(s, /\.eq\("trial_run_id", trialId\)/);
  assert.match(s, /\.eq\("status", "completed"\)/);
  assert.match(s, /\.from\("storage_assets"\)/);
  assert.match(s, /\.eq\("kind", "analysis_frame"\)/);
  assert.match(s, /\.in\("analysis_job_id", samples\.map/);
  assert.match(s, /<EventThumbnailImage/);
  assert.match(s, /Registro informativo · não é alerta/);
  assert.doesNotMatch(s, /createAdminClient/);
  assert.doesNotMatch(s, /\.from\("events"\)\.insert/);
});
