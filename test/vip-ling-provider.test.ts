import assert from "node:assert/strict";
import test from "node:test";
import OpenAI from "openai";
import { CameraProfileSchema } from "../src/contracts/camera-profile";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence";
import { configuredMonitoriaModel, configuredMonitoriaVisionModel, VIP_LING_MODEL } from "../src/ai/model-policy";
import { resolveVisionRouteExecution } from "../src/vision/plans";
import { DeepInfraVisionProvider } from "../src/vision/deepinfra-provider";
import { estimateVisionCostBreakdown } from "../src/vision/cost";
import type { AnalyzeEventInput } from "../src/vision/types";

const event = {
  schemaVersion: "1.5", headline: "Movimento na entrada", primaryEventType: "person_present",
  summary: "Movimento visível na área monitorada.", observations: [], people: [], vehicles: [], objects: [],
  stateObservations: [], sessionSignals: [], entityRelations: [], sceneComplexity: EmptySceneComplexity,
  zoneIds: [], tags: [], confidence: 0.8, requiresReview: false, reviewReasons: [],
};
function input(): AnalyzeEventInput {
  return {
    organizationId: "55555555-5555-4555-8555-555555555555", eventId: "66666666-6666-4666-8666-666666666666",
    startedAt: "2026-10-26T10:00:00Z", endedAt: "2026-10-26T10:01:00Z",
    profile: CameraProfileSchema.parse({
      cameraId: "55555555-5555-4555-8555-555555555555", profileVersion: 1,
      environmentDescription: "Entrada interna de uma loja com balcão e porta visível.",
      monitoringGoals: ["Acompanhar acontecimentos na entrada"], ignoreInstructions: [], zones: [], timezone: "America/Sao_Paulo",
    }),
    frames: [{ label: "peak", capturedAt: "2026-10-26T10:00:30Z", imageUrl: "data:image/jpeg;base64,aW1hZ2U=" }],
    localMetrics: { peakMotionPercent: 10, meanMotionPercent: 5, durationSeconds: 60 },
  };
}
function client(payload: unknown, finish = "stop", inspect?: (body: any, url: string, headers: Headers) => void) {
  return new OpenAI({
    apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
    fetch: async (url, init) => {
      inspect?.(JSON.parse(String(init?.body)), String(url), new Headers(init?.headers));
      return new Response(JSON.stringify({
        id: "ling-test-response", object: "chat.completion", created: 1, model: VIP_LING_MODEL,
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(payload) }, finish_reason: finish }],
        usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
}

test("Ling pilot changes VIP vision routes only; Standard and text policy stay on OpenAI", () => {
  const previous = process.env.MONITORIA_VIP_VISION_MODEL;
  process.env.MONITORIA_VIP_VISION_MODEL = VIP_LING_MODEL;
  try {
    assert.equal(configuredMonitoriaVisionModel("standard"), "gpt-5-nano");
    assert.equal(configuredMonitoriaModel("vip"), "gpt-6-luna");
    for (const route of ["economic", "balanced", "strong"] as const) {
      const execution = resolveVisionRouteExecution("intensive", route, "vip");
      assert.equal(execution.model, VIP_LING_MODEL);
      assert.equal(execution.verifierModel, VIP_LING_MODEL);
      assert.equal(resolveVisionRouteExecution("intensive", route, "standard").model, "gpt-5-nano");
    }
    assert.equal(resolveVisionRouteExecution("intensive", "deterministic", "vip").model, null);
  } finally {
    if (previous === undefined) delete process.env.MONITORIA_VIP_VISION_MODEL;
    else process.env.MONITORIA_VIP_VISION_MODEL = previous;
  }
});

test("DeepInfra uses Chat Completions, schema and image input; returns provider and token usage", async () => {
  let requests = 0;
  const provider = new DeepInfraVisionProvider({ client: client(event, "stop", (body, url, headers) => {
    requests++;
    assert.equal(url, "https://api.deepinfra.com/v1/openai/chat/completions");
    assert.equal(headers.get("authorization"), "Bearer test-only-key");
    assert.equal(body.model, VIP_LING_MODEL);
    assert.equal(body.response_format.type, "json_schema");
    assert.equal(body.messages[0].content[1].type, "image_url");
    assert.equal(body.reasoning_effort, "none");
    assert.equal(body.reasoning, undefined);
    assert.equal(body.store, undefined);
  }) });
  const result = await provider.analyzeEvent(input());
  assert.equal(requests, 1);
  assert.equal(result.provider, "deepinfra");
  assert.equal(result.model, VIP_LING_MODEL);
  assert.equal(result.event.headline, event.headline);
  assert.equal(result.usage.inputTokens, 1000);
  assert.equal(result.usage.outputTokens, 200);
  assert.equal(result.usage.cachedInputTokens, 0);
});

test("invalid or truncated model output cannot become a completed event", async () => {
  await assert.rejects(new DeepInfraVisionProvider({ client: client({ private_text: "sensitive" }) }).analyzeEvent(input()), /deepinfra_invalid_structured_response/);
  await assert.rejects(new DeepInfraVisionProvider({ client: client(event, "length") }).analyzeEvent(input()), /deepinfra_incomplete_structured_response/);
});

test("DeepInfra validates the initial camera profile using the same image contract", async () => {
  const profile = {
    operationalContext: "commerce", environmentDescription: "Entrada interna de uma loja com balcão e porta principal visível.",
    sceneType: "indoor", fixedElements: ["porta"], monitoringGoals: ["Acompanhar entradas", "Acompanhar saídas"],
    ignoreInstructions: [], zones: [{ name: "Entrada", type: "entry", personRoleHint: "none", description: "Passagem da porta.", polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }],
    privacyNotes: ["Não identificar pessoas"], imageQuality: { overall: "good", lighting: "Uniforme", visibility: "Porta visível", limitations: [] }, confidence: 0.8,
  };
  const provider = new DeepInfraVisionProvider({ client: client(profile, "stop", (body) => {
    assert.equal(body.response_format.json_schema.name, "monitoria_camera_profile_draft");
    assert.equal(body.messages[0].content[1].image_url.url, "data:image/jpeg;base64,aW1hZ2U=");
  }) });
  const result = await provider.analyzeCameraProfile({ organizationId: input().organizationId, cameraId: input().profile.cameraId,
    cameraName: "Entrada", cameraDescription: "Loja", siteName: "Loja", timezone: "America/Sao_Paulo", capturedAt: input().startedAt,
    initialMonitoringGoals: ["Acompanhar entradas"], imageUrl: input().frames[0].imageUrl });
  assert.equal(result.provider, "deepinfra");
  assert.equal(result.profile.zones[0].type, "entry");
});

test("missing DeepInfra key fails explicitly instead of silently charging OpenAI", () => {
  const previous = process.env.DEEPINFRA_API_KEY;
  delete process.env.DEEPINFRA_API_KEY;
  try { assert.throws(() => new DeepInfraVisionProvider(), /deepinfra_api_key_missing/); }
  finally { if (previous !== undefined) process.env.DEEPINFRA_API_KEY = previous; }
});

test("Ling standard tier pricing uses documented cache pricing", () => {
  const cost = estimateVisionCostBreakdown(VIP_LING_MODEL, { inputTokens: 1000000, cachedInputTokens: 600000, outputTokens: 1000000, reasoningTokens: 0, totalTokens: 2000000 });
  assert.equal(cost.rates.inputUsdPer1M, 0.06);
  assert.equal(cost.rates.outputUsdPer1M, 0.18);
  assert.ok(Math.abs(cost.totalCostUsd - 0.2112) < 1e-10);
});

test("rejected paid Ling responses expose token accounting without output content", async () => {
  const provider = new DeepInfraVisionProvider({ client: client(event, "length") });
  await assert.rejects(provider.analyzeEvent(input()), (error: any) => {
    assert.equal(error.name, "DeepInfraResponseError");
    assert.equal(error.paidCall.usage.inputTokens, 1000);
    assert.equal(error.paidCall.usage.outputTokens, 200);
    assert.equal(error.paidCall.role, "primary");
    assert.equal(error.paidCall.outputText, undefined);
    return true;
  });
});

test("Ling rules remove explicit non-events without inventing positive observations", async () => {
  const { normalizeLingEvent, LING_EVENT_RULES } = await import("../src/vision/ling-event-rules");
  const result = normalizeLingEvent({ ...event, observations: [
    { type: "person_exited", description: "Não há saída de pessoa confirmada.", offsetSeconds: 0, zoneIds: [], confidence: 0.95 },
    { type: "person_present", description: "Pessoa permanece sentada junto ao computador.", offsetSeconds: 0, zoneIds: [], confidence: 0.9 },
  ] });
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].type, "person_present");
  assert.equal(result.requiresReview, true);
  assert.match(LING_EVENT_RULES, /carro\/moto não são pessoas/);
});


test("absence guard preserves an observed action with a negative modifier", async () => {
  const { normalizeLingEvent } = await import("../src/vision/ling-event-rules");
  const result = normalizeLingEvent({ ...event, observations: [
    { type: "person_present", description: "Sem soltar a caixa, pessoa atravessa a área.", offsetSeconds: 0, zoneIds: [], confidence: 0.9 },
  ] });
  assert.equal(result.observations.length, 1);
  assert.equal(result.requiresReview, false);
});
