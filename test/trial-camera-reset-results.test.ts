import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const read = (path: string) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("novo teste recebe câmera e instante de início no painel", async () => {
  const page = await read("app/dashboard/trial/page.tsx");
  const occurrences = page.match(/<StandardTrialEvents organizationId=\{organization\.id\} trialId=\{trial\.id\} cameraId=\{trial\.cameraId\} captureStartedAt=\{trial\.captureStartedAt\} \/>/g) ?? [];
  assert.equal(occurrences.length, 2, "running and exploration panels need scoping");
});

test("resultados e imagens isolados por câmera e data sem excluir histórico", async () => {
  const component = await read("app/dashboard/trial/standard-trial-events.tsx");
  assert.match(component, /cameraId: string \| null/);
  assert.match(component, /captureStartedAt: string \| null/);
  assert.match(component, /\.eq\("camera_id", cameraId \?\?/);
  assert.match(component, /\.gte\("started_at", captureStartedAt \?\? now\)/);
  assert.match(component, /\.eq\("trial_run_id", trialId\)/);
  assert.match(component, /captureStartedAt \? new Date\(captureStartedAt\)\.getTime\(\) : Date\.now\(\)/);
  assert.doesNotMatch(component, /\.eq\("camera_id", "9237b444-7901-47ba-bbce-05b519cec44f"\)/);
  assert.match(component, /\.from\("storage_assets"\)/);
  assert.doesNotMatch(component, /\.delete\(/);
});

test("contagem de acontecimentos zera durante nova preparação e usa só nova câmera", async () => {
  const data = await read("src/lib/trial-data.ts");
  assert.match(data, /\.eq\("camera_id", trial\.cameraId \?\?/);
  assert.match(data, /\.gte\("started_at", trial\.captureStartedAt \?\? new Date\(\)\.toISOString\(\)\)/);
});
