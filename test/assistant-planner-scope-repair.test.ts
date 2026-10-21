import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { planDeterministicallyV2 } from "../src/assistant/deterministic-v2";

const require = createRequire(import.meta.url);
const repoSite = "11111111-1111-4111-8111-111111111111";
const camera = "22222222-2222-4222-8222-222222222222";
const foreignCamera = "99999999-9999-4999-8999-999999999999";
const directory = {
  sites: [{ id: repoSite, name: "Loja Centro", timezone: "America/Sao_Paulo" }],
  cameras: [{ id: camera, name: "Entrada", siteId: repoSite, sourceKind: "live_camera" as const }],
  zones: [], visualEntities: [], processes: [],
};
const base = {
  currentDate: "2026-10-21", timezone: "America/Sao_Paulo",
  selectedFrom: null, selectedTo: null, selectedCameraId: null,
  selectedSiteId: null, directory, history: [],
};

test("OpenAI retries an invalid scope once, validates the repair, and counts both calls", async () => {
  const { build } = require("esbuild");
  const output = resolve("work/assistant-planner-scope-" + process.pid);
  await mkdir(output, { recursive: true });
  await build({
    entryPoints: ["src/assistant/openai.ts"], bundle: true,
    platform: "node", format: "esm", packages: "external",
    outfile: output + "/provider.mjs",
    plugins: [{ name: "synthetic-planner", setup(builder: any) {
      builder.onResolve({
        filter: /^(openai|@\/src\/lib\/supabase\/admin|@\/src\/ai\/model-policy)$/,
      }, () => ({ path: resolve("test/fixtures/assistant-followup-provider.ts") }));
    } }],
  });
  const api = await import(pathToFileURL(output + "/provider.mjs").href);
  const modelPlan = planDeterministicallyV2({ ...base, message: "Quais câmeras estão offline?" }).plan;
  const invalid = {
    ...modelPlan,
    operations: modelPlan.operations.map(op => ({ ...op, cameraId: foreignCamera })),
  };
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic-test-no-network";
  try {
    let authorizations = 0;
    const state: any = (globalThis as any).__followupProvider = {
      requests: [], responses: [invalid, modelPlan], fail: false,
    };
    const result = await api.planAssistantQuery({
      ...base, organizationId: "standard",
      message: "Analise a saúde das câmeras e explique quais estão com falhas",
      authorizeProvider: async () => { authorizations++; },
    });
    assert.equal(result.source, "openai_fallback_v2");
    assert.equal(result.plan.operations[0].cameraId, null);
    assert.equal(result.usage.totalTokens, 200);
    assert.equal(authorizations, 1);
    assert.equal(state.requests.length, 2);
    assert.equal(state.requests[0].store, false);
    assert.match(state.requests[1].instructions, /CORREÇÃO/);

    state.requests = [];
    state.responses = [invalid, invalid];
    const degraded = await api.planAssistantQuery({
      ...base, organizationId: "standard",
      message: "Analise a saúde das câmeras e explique quais estão com falhas",
      authorizeProvider: async () => {},
    });
    assert.equal(degraded.source, "deterministic_after_fallback");
    assert.equal(degraded.usage.totalTokens, 200);
    assert.equal(state.requests.length, 2);
    assert.ok(degraded.plan.operations.every(op => op.cameraId !== foreignCamera));
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
    delete (globalThis as any).__followupProvider;
  }
});
