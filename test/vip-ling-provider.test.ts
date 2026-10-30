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
function lingStreamResponse(response: any) {
  const text = response.choices?.[0]?.message.content ?? "";
  const base = { id: response.id, object: "chat.completion.chunk", created: 1, model: VIP_LING_MODEL };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { content: text.slice(0, 20) }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: { content: text.slice(20) }, finish_reason: response.choices?.[0]?.finish_reason ?? null }] },
    { ...base, choices: [], ...(response.usage ? { usage: response.usage } : {}) },
  ];
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", {
    status: 200, headers: { "content-type": "text/event-stream" },
  });
}

function client(payload: unknown, finish = "stop", inspect?: (body: any, url: string, headers: Headers) => void) {
  return new OpenAI({
    apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
    fetch: async (url, init) => {
      inspect?.(JSON.parse(String(init?.body)), String(url), new Headers(init?.headers));
      return lingStreamResponse({
        id: "ling-test-response", object: "chat.completion", created: 1, model: VIP_LING_MODEL,
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(payload) }, finish_reason: finish }],
        usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
      });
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
    assert.equal(body.messages[1].content[1].type, "image_url");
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
    assert.equal(body.messages[1].content[1].image_url.url, "data:image/jpeg;base64,aW1hZ2U=");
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

test("DeepInfra transport failure exposes only safe accounting identifiers", async () => {
  const failing = new OpenAI({ apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
    fetch: async () => new Response(JSON.stringify({ error: { message: "private provider message" } }), { status: 503 }),
  });
  const { DeepInfraRequestError } = await import("../src/vision/deepinfra-provider");
  await assert.rejects(new DeepInfraVisionProvider({ client: failing }).analyzeEvent(input()), (error: unknown) => {
    assert.ok(error instanceof DeepInfraRequestError);
    assert.equal(error.status, 503);
    assert.equal(error.role, "primary");
    assert.match(error.requestId, /^[a-f0-9-]{36}$/);
    assert.equal(error.message, "deepinfra_request_failed");
    assert.ok(!JSON.stringify(error).includes("private provider message"));
    return true;
  });
});

test("failed Ling verification retains completed primary and records the failure once", async () => {
  const { analyzeEventThroughGateway } = await import("../src/vision/inference-gateway");
  const previousFetch = globalThis.fetch;
  const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "DEEPINFRA_API_KEY", "MONITORIA_VIP_VISION_MODEL"] as const;
  const previous = names.map(name => process.env[name]);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
  process.env.DEEPINFRA_API_KEY = "test-only-key";
  process.env.MONITORIA_VIP_VISION_MODEL = VIP_LING_MODEL;
  let calls = 0;
  const sample = input();
  sample.profile.visualEntities = [{ id: "77777777-7777-4777-8777-777777777777", name: "Porta", type: "access_barrier",
    polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }],
    stateDefinitions: [{ state: "open", description: "Aberta" }, { state: "closed", description: "Fechada" }],
    primaryOperationalMarker: true, minConfidence: 0.8, reliability: "high" }];
  globalThis.fetch = async (url) => {
    if (String(url).includes("/rpc/acquire_monitoria_ling_permit")) return new Response(JSON.stringify({ allowed: true, decision: "closed", permit_id: "test-permit" }), { headers: { "content-type": "application/json" } });
    if (String(url).includes("/rpc/settle_monitoria_ling_permit")) return new Response("true", { headers: { "content-type": "application/json" } });
    if (String(url).includes("supabase.co")) return new Response(JSON.stringify({ id: "vip-project" }), { status: 200, headers: { "content-type": "application/json" } });
    calls++;
    if (calls === 2) return new Response(JSON.stringify({ error: { message: "unavailable" } }), { status: 503 });
    return lingStreamResponse({ id: "primary-paid-response", choices: [{ message: { content: JSON.stringify(event) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } });
  };
  try {
    const outcome = await analyzeEventThroughGateway(sample, "intensive");
    assert.equal(calls, 2);
    assert.equal(outcome.failedVerification?.role, "verifier");
    assert.equal(outcome.failedVerification?.usage, null);
    assert.ok(JSON.parse(JSON.stringify(outcome)).failedVerification.requestId);
    assert.equal(outcome.final.responseId, "primary-paid-response");
    assert.equal(outcome.attempts.length, 1);
    assert.equal(outcome.verified, false);
    assert.equal(outcome.final.event.requiresReview, true);
    assert.ok(outcome.final.event.reviewReasons.includes("verification_provider_failed"));
    assert.equal(outcome.final.usage.outputTokens, 200);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
  }
});

test("missing provider usage or response id remains an unknown-cost failure", async () => {
  const { DeepInfraRequestError, describeDeepInfraFailure } = await import("../src/vision/deepinfra-provider");
  for (const missing of ["usage", "id"]) {
    const mock = new OpenAI({ apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
      fetch: async () => {
        const response: any = { id: "test-response", choices: [{ message: { content: JSON.stringify(event) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } };
        delete response[missing];
        return lingStreamResponse(response);
      },
    });
    await assert.rejects(new DeepInfraVisionProvider({ client: mock }).analyzeEvent(input()), (error: unknown) => {
      assert.ok(error instanceof DeepInfraRequestError);
      const descriptor = JSON.parse(JSON.stringify(describeDeepInfraFailure(error)));
      assert.equal(descriptor.usage, null);
      assert.equal(descriptor.responseId, null);
      assert.ok(descriptor.requestId);
      return true;
    });
  }
});

test("durable fallback uses Luna once on VIP and never changes Standard", async () => {
  const { analyzeEventThroughGateway } = await import("../src/vision/inference-gateway");
  const previousFetch = globalThis.fetch;
  const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPENAI_API_KEY", "MONITORIA_VIP_VISION_MODEL"] as const;
  const previous = names.map(name => process.env[name]);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
  process.env.OPENAI_API_KEY = "test-only-key";
  process.env.MONITORIA_VIP_VISION_MODEL = VIP_LING_MODEL;
  try {
    for (const vip of [true, false]) {
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        if (String(url).includes("supabase.co")) return new Response(JSON.stringify(vip ? { id: "vip-project" } : null), { status: 200, headers: { "content-type": "application/json" } });
        calls++;
        assert.equal(String(url), "https://api.openai.com/v1/responses");
        const body = JSON.parse(String(init?.body));
        assert.equal(body.model, vip ? "gpt-6-luna" : "gpt-5-nano");
        if (vip) assert.ok(body.max_output_tokens >= 8192);
        return new Response(JSON.stringify({ id: "resp_fallback", object: "response", created_at: 1, status: "completed",
          output: [{ id: "msg_test", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", annotations: [], text: JSON.stringify(event) }] }],
          usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 } }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const outcome = await analyzeEventThroughGateway(input(), "intensive", { recoverDeepInfraFailure: true });
      assert.equal(calls, 1);
      assert.equal(outcome.final.model, vip ? "gpt-6-luna" : "gpt-5-nano");
      assert.equal(outcome.recoveryFallback, vip);
      assert.equal(outcome.final.usage.inputTokens, 1000);
    }
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
  }
});

test("incomplete paid recovery records usage without another automatic call", async () => {
  const { OpenAIVisionProvider, VisionRecoveryError } = await import("../src/vision/openai-provider");
  let calls = 0;
  const mock = new OpenAI({ apiKey: "test-only-key", maxRetries: 0, fetch: async () => {
    calls++;
    return new Response(JSON.stringify({ id: "resp_incomplete", object: "response", status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
      output: [], usage: { input_tokens: 1000, output_tokens: 4000, total_tokens: 5000 } }), { status: 200, headers: { "content-type": "application/json" } });
  } });
  const provider = new OpenAIVisionProvider({ client: mock, model: "gpt-6-luna", requestTimeoutMs: 120000, retryIncomplete: false });
  await assert.rejects(provider.analyzeEvent(input()), (error: unknown) => {
    assert.ok(error instanceof VisionRecoveryError);
    assert.equal(error.failure.responseId, "resp_incomplete");
    assert.equal(error.failure.usage?.outputTokens, 4000);
    assert.equal(error.failure.provider, "openai");
    return true;
  });
  assert.equal(calls, 1);
});

test("Ling reuses a stable cache prefix across events while keeping variable evidence separate", async () => {
  const requests: any[] = [];
  const provider = new DeepInfraVisionProvider({ client: client(event, "stop", body => requests.push(body)) });
  const first = input();
  const { assessPreflightComplexity } = await import("../src/vision/complexity-router");
  const second = { ...input(), eventId: "88888888-8888-4888-8888-888888888888", startedAt: "2026-10-26T10:05:00Z",
    routingDecision: { ...assessPreflightComplexity(first, "intensive"), preflightScore: 88 } };
  await provider.analyzeEvent(first);
  await provider.analyzeEvent(second);
  assert.equal(requests[0].messages[0].role, "system");
  assert.equal(requests[0].messages[0].content, requests[1].messages[0].content);
  assert.equal(requests[0].prompt_cache_key, requests[1].prompt_cache_key);
  assert.notEqual(requests[0].messages[1].content[0].text, requests[1].messages[1].content[0].text);
  assert.ok(!requests[0].messages[0].content.includes(first.eventId));
  assert.equal(requests[0].stream, true);
  assert.equal(requests[0].stream_options.include_usage, true);
  assert.equal(requests[0].service_tier, undefined);
  assert.equal(requests[0].prompt_cache_options, undefined);
  await provider.analyzeEvent({ ...second, organizationId: "99999999-9999-4999-8999-999999999999" });
  assert.notEqual(requests[1].prompt_cache_key, requests[2].prompt_cache_key);
  await provider.analyzeEvent({ ...second, profile: { ...second.profile, profileVersion: 2 } });
  assert.notEqual(requests[1].prompt_cache_key, requests[3].prompt_cache_key);
});

test("streamed cache usage and timing survive the final usage-only chunk", async () => {
  const mock = new OpenAI({ apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
    fetch: async () => lingStreamResponse({ id: "cache-response", choices: [{ message: { content: JSON.stringify(event) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 800 }, completion_tokens: 200, total_tokens: 1200 } }),
  });
  const result = await new DeepInfraVisionProvider({ client: mock }).analyzeEvent(input());
  assert.equal(result.usage.cachedInputTokens, 800);
  assert.equal(result.timings?.streamed, true);
  assert.equal(result.timings?.receivedCharacters, JSON.stringify(event).length);
  assert.notEqual(result.timings?.timeToFirstTokenMs, null);
});

test("interrupted stream preserves known paid usage and never exposes partial content", async () => {
  const { DeepInfraResponseError } = await import("../src/vision/deepinfra-provider");
  const base = { id: "paid-interrupted", object: "chat.completion.chunk", created: 1, model: VIP_LING_MODEL };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { content: "private partial content" }, finish_reason: null }] },
    { ...base, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } },
    { error: { message: "private provider error" } },
  ];
  const mock = new OpenAI({ apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
    fetch: async () => new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } }),
  });
  await assert.rejects(new DeepInfraVisionProvider({ client: mock }).analyzeEvent(input()), (error: unknown) => {
    assert.ok(error instanceof DeepInfraResponseError);
    assert.equal(error.paidCall.usage.outputTokens, 200);
    assert.equal(error.paidCall.responseId, "paid-interrupted");
    assert.equal(error.paidCall.timings?.receivedCharacters, 23);
    assert.ok(!JSON.stringify(error).includes("private"));
    return true;
  });
});

test("a stalled stream is aborted at the total deadline after response headers", { timeout: 5000 }, async (t) => {
  const { DeepInfraRequestError, DEEPINFRA_PRIMARY_TIMEOUT_MS } = await import("../src/vision/deepinfra-provider");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ready!: () => void;
  const responseReady = new Promise<void>(resolve => { ready = resolve; });
  let aborted = false;
  const mock = new OpenAI({ apiKey: "test-only-key", baseURL: "https://api.deepinfra.com/v1/openai", maxRetries: 0,
    fetch: async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"id":"stalled","choices":[{"index":0,"delta":{"content":"{"},"finish_reason":null}]}\n\n'));
        init?.signal?.addEventListener("abort", () => { aborted = true; controller.error(new DOMException("aborted", "AbortError")); }, { once: true });
      } });
      ready();
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  const pending = new DeepInfraVisionProvider({ client: mock }).analyzeEvent(input());
  const checked = assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof DeepInfraRequestError);
    assert.equal(error.message, "deepinfra_request_timeout");
    assert.ok((error.timings?.receivedCharacters ?? 0) > 0);
    return true;
  });
  await responseReady;
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(DEEPINFRA_PRIMARY_TIMEOUT_MS);
  await checked;
  assert.equal(aborted, true);
});

// Exercise the actual gateway and HTTP adapters, without paid provider calls.
for (const scenario of ["cooldown", "probe_inflight", "probe_success", "probe_failure", "unavailable", "settle_unavailable", "standard", "deterministic"] as const) {
  test(`shared Ling circuit gateway: ${scenario}`, async () => {
    const { analyzeEventThroughGateway } = await import("../src/vision/inference-gateway");
    const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPENAI_API_KEY", "DEEPINFRA_API_KEY", "MONITORIA_VIP_VISION_MODEL", "MONITORIA_LING_CIRCUIT_ENABLED"] as const;
    const previous = names.map(name => process.env[name]);
    const previousFetch = globalThis.fetch;
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-only-key",
      OPENAI_API_KEY: "test-only-key", DEEPINFRA_API_KEY: "test-only-key", MONITORIA_VIP_VISION_MODEL: VIP_LING_MODEL, MONITORIA_LING_CIRCUIT_ENABLED: "true" });
    const denied = scenario === "cooldown" || scenario === "probe_inflight";
    let acquires = 0, lingCalls = 0, openaiCalls = 0;
    const settlements: boolean[] = [];
    globalThis.fetch = async (url, init) => {
      const path = String(url);
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
      if (path.includes("/rpc/acquire_monitoria_ling_permit")) {
        acquires++;
        assert.equal(JSON.parse(String(init?.body)).p_organization_id, input().organizationId);
        if (scenario === "unavailable") return json({ message: "unavailable" }, 503);
        return json({ allowed: !denied, decision: denied ? scenario : "probe", permit_id: denied ? null : "00000000-0000-4000-8000-000000000001" });
      }
      if (path.includes("/rpc/settle_monitoria_ling_permit")) {
        settlements.push(JSON.parse(String(init?.body)).p_success);
        if (scenario === "settle_unavailable") return json({ message: "unavailable" }, 503);
        return json(true);
      }
      if (path.includes("supabase.co")) return json(scenario === "standard" ? null : { id: "vip-project" });
      if (path.includes("deepinfra.com")) {
        lingCalls++;
        if (scenario === "probe_failure") return json({ error: { message: "overloaded" } }, 503);
        return lingStreamResponse({ id: "ling-circuit-result", choices: [{ message: { content: JSON.stringify(event) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } });
      }
      openaiCalls++;
      assert.equal(path, "https://api.openai.com/v1/responses");
      return json({ id: "resp_circuit", object: "response", status: "completed", output: [{ id: "msg_test", type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", annotations: [], text: JSON.stringify(event) }] }], usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 } });
    };
    try {
      const sample = input();
      if (scenario === "deterministic") {
        sample.profile.intelligence.complexityRoutingEnabled = true;
        sample.localMetrics = { peakMotionPercent: 0, meanMotionPercent: 0, durationSeconds: 1, deterministicDisposition: "ignore" };
      }
      if (scenario === "probe_failure") {
        await assert.rejects(analyzeEventThroughGateway(sample, "intensive", { allowVerification: async () => false }), /deepinfra_request_failed/);
        assert.deepEqual(settlements, [false]);
        assert.equal(lingCalls, 1);
        assert.equal(openaiCalls, 0);
      } else {
        const result = await analyzeEventThroughGateway(sample, "intensive", { allowVerification: async () => false });
        if (denied) {
          assert.equal(result.final.model, "gpt-6-luna");
          assert.equal(result.recoveryFallback, true);
          assert.equal(result.recoveryReason, `provider_${scenario}`);
          assert.equal(result.providerCircuit, scenario);
          assert.equal(lingCalls, 0);
          assert.equal(openaiCalls, 1);
          assert.deepEqual(settlements, []);
        } else if (scenario === "standard" || scenario === "deterministic") {
          assert.equal(acquires, 0);
          assert.equal(lingCalls, 0);
          assert.equal(result.final.model, scenario === "standard" ? "gpt-5-nano" : "deterministic-v1");
        } else {
          assert.equal(lingCalls, 1);
          assert.equal(openaiCalls, 0);
          assert.deepEqual(settlements, scenario === "unavailable" ? [] : [true]);
          assert.equal(result.providerCircuit, scenario === "unavailable" ? "unavailable" : "probe");
        }
      }
    } finally {
      globalThis.fetch = previousFetch;
      names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
    }
  });
}

test("reasoning stream is counted without storing private reasoning or mistaking it for answer text", async () => {
  const chunks = [
    { id: "reasoning-result", choices: [{ index: 0, delta: { reasoning_content: "private reasoning" }, finish_reason: null }] },
    { id: "reasoning-result", choices: [{ index: 0, delta: { content: JSON.stringify(event) }, finish_reason: "stop" }] },
    { id: "reasoning-result", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 220, total_tokens: 1220, completion_tokens_details: { reasoning_tokens: 20 } } },
  ];
  const mock = new OpenAI({ apiKey: "test-only-key", maxRetries: 0, fetch: async () => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }) });
  const result = await new DeepInfraVisionProvider({ client: mock }).analyzeEvent(input());
  assert.equal(result.timings?.receivedReasoningCharacters, 17);
  assert.equal(result.timings?.receivedCharacters, JSON.stringify(event).length);
  assert.equal(result.usage.reasoningTokens, 20);
  assert.ok(result.timings?.timeToFirstChunkMs !== null);
  assert.ok(!JSON.stringify(result).includes("private reasoning"));
});

test("Ling cannot confirm a transition from one actual frame", async () => {
  const { normalizeLingEvent } = await import("../src/vision/ling-event-rules");
  const sample = input();
  const fake = { ...event, headline: "Portão fechou", summary: "Portão fechou.", stateObservations: [{
    entityId: "77777777-7777-4777-8777-777777777777", observedState: "closed", previousVisibleState: "open",
    transitionVisible: true, persistenceVisible: false, description: "Portão fechou", frameLabels: ["peak"], visibility: "clear", confidence: 0.95, limitations: [] }] };
  const guarded = normalizeLingEvent(fake, sample.frames);
  assert.equal(guarded.stateObservations[0].observedState, "closed");
  assert.equal(guarded.stateObservations[0].transitionVisible, false);
  assert.equal(guarded.stateObservations[0].previousVisibleState, null);
  assert.equal(guarded.requiresReview, true);
  assert.ok(guarded.reviewReasons.includes("single_frame_transition_unconfirmed"));
  assert.ok(!guarded.headline.includes("fechou"));
  const distinct = [{ ...sample.frames[0], label: "start" as const, capturedAt: "2026-10-26T10:00:00Z", imageUrl: "data:image/jpeg;base64,YQ==" }, sample.frames[0]];
  const valid = normalizeLingEvent({ ...fake, stateObservations: [{ ...fake.stateObservations[0], frameLabels: ["start", "peak"] }] }, distinct);
  assert.equal(valid.stateObservations[0].observedState, "closed");
  assert.equal(valid.stateObservations[0].transitionVisible, true);
  const citedDuplicates = [distinct[0], { ...distinct[0], label: "peak" as const }, { ...sample.frames[0], label: "end" as const }];
  assert.equal(normalizeLingEvent({ ...fake, stateObservations: [{ ...fake.stateObservations[0], frameLabels: ["start", "peak"] }] }, citedDuplicates).stateObservations[0].transitionVisible, false);
  const duplicate = [{ ...sample.frames[0], label: "start" as const, capturedAt: "2026-10-26T10:00:00Z" }, sample.frames[0]];
  assert.equal(normalizeLingEvent(fake, duplicate).stateObservations[0].transitionVisible, false);
});

test("VIP Ling economic route preserves peak with temporal endpoints for access marker", async () => {
  const { analyzeEventThroughGateway } = await import("../src/vision/inference-gateway");
  const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "DEEPINFRA_API_KEY", "MONITORIA_VIP_VISION_MODEL"] as const;
  const previous = names.map(name => process.env[name]);
  const previousFetch = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-only-key", DEEPINFRA_API_KEY: "test-only-key", MONITORIA_VIP_VISION_MODEL: VIP_LING_MODEL });
  const sample = input();
  sample.profile.visualEntities = [{ id: "77777777-7777-4777-8777-777777777777", name: "Porta", type: "access_barrier", polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], stateDefinitions: [{ state: "open", description: "Aberta" }, { state: "closed", description: "Fechada" }], primaryOperationalMarker: true, minConfidence: 0.8, reliability: "medium" }];
  sample.profile.intelligence.complexityRoutingEnabled = true;
  sample.frames = ["start", "peak", "extra", "end"].map((label, i) => ({ label: label as "start" | "peak" | "extra" | "end", capturedAt: `2026-10-26T10:00:0${i}Z`, imageUrl: `data:image/jpeg;base64,${i}` }));
  let images: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.includes("/rpc/acquire")) return new Response(JSON.stringify({ allowed: true, decision: "closed", permit_id: "permit" }), { headers: { "content-type": "application/json" } });
    if (path.includes("/rpc/settle")) return new Response("true", { headers: { "content-type": "application/json" } });
    if (path.includes("supabase.co")) return new Response(JSON.stringify({ id: "vip-project" }), { headers: { "content-type": "application/json" } });
    images = JSON.parse(String(init?.body)).messages[1].content.filter((x: any) => x.type === "image_url").map((x: any) => x.image_url.url);
    return lingStreamResponse({ id: "three-frames", choices: [{ message: { content: JSON.stringify(event) }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } });
  };
  try {
    const result = await analyzeEventThroughGateway(sample, "intensive", { allowVerification: async () => false });
    assert.equal(result.routing.initialRoute, "economic");
    assert.deepEqual(images, [sample.frames[0].imageUrl, sample.frames[1].imageUrl, sample.frames[3].imageUrl]);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
  }
});

test("unsupported barrier narrative is suppressed without corrupting unrelated visual states", async () => {
  const { normalizeLingEvent } = await import("../src/vision/ling-event-rules");
  const frame = input().frames;
  const id1 = "77777777-7777-4777-8777-777777777777";
  const id2 = "88888888-8888-4888-8888-888888888888";
  const state = { observedState: "closed", previousVisibleState: null, transitionVisible: false, persistenceVisible: false,
    description: "Estado visível", frameLabels: ["peak"], visibility: "clear", confidence: 0.9, limitations: [] };
  const misleading = { ...event, headline: "Fechamento do portão", summary: "O portão fechou.", stateObservations: [{ ...state, entityId: id1 }, { ...state, entityId: id2 }] };
  const guarded = normalizeLingEvent(misleading, frame, [id1]);
  assert.equal(guarded.stateObservations[0].observedState, "closed");
  assert.equal(guarded.stateObservations[1].observedState, "closed");
  assert.equal(guarded.headline, "Estado da abertura precisa de revisão");
  const missing = normalizeLingEvent({ ...misleading, stateObservations: [] }, frame, [id1]);
  assert.equal(missing.requiresReview, true);
  assert.equal(missing.headline, "Estado da abertura precisa de revisão");
});

test("Ling child triage excludes staff, staff/ignore zones and occluded people while preserving eligible children", async () => {
  const { normalizeLingAgeScope } = await import("../src/vision/ling-event-rules");
  const { EmptyPersonAppearance } = await import("../src/contracts/person-memory");
  const profile = input().profile;
  profile.monitoringGoals.push("PROINF_CHILD_ADULT_CLASSIFICATION");
  const publicId = "77777777-7777-4777-8777-777777777777", staffId = "88888888-8888-4888-8888-888888888888", ignoreId = "99999999-9999-4999-8999-999999999999";
  const polygon = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
  profile.zones = [{ id: publicId, name: "Clientes", type: "service", personRoleHint: "customer", description: "Público", polygon },
    { id: staffId, name: "Balcão interno", type: "service", personRoleHint: "staff", description: "Trabalho", polygon },
    { id: ignoreId, name: "Ignorar", type: "ignore", personRoleHint: "none", description: "Exclusão", polygon }];
  const person = { localTrackId: "P1", role: "customer", roleConfidence: 0.8, upperClothingColor: "gray", lowerClothingColor: "unknown", accessories: [], carrying: [], zoneIds: [publicId], appearance: { ...EmptyPersonAppearance, visibility: "clear" }, confidence: 0.8, apparentAgeGroup: "child", apparentAgeGroupConfidence: 0.7 };
  for (const override of [{ role: "staff" }, { zoneIds: [staffId] }, { zoneIds: [ignoreId] }, { zoneIds: [] }, { appearance: { ...person.appearance, visibility: "partial" } }]) {
    const result = normalizeLingAgeScope({ ...event, summary: "Uma criança observa a entrada.", tags: ["probable_child"], people: [{ ...person, ...override }] }, profile);
    assert.equal(result.people[0].apparentAgeGroup, "unknown");
    assert.equal(result.people[0].apparentAgeGroupConfidence, 0);
    assert.ok(!result.tags.includes("probable_child"));
    assert.ok(!result.summary.includes("criança"));
  }
  const valid = normalizeLingAgeScope({ ...event, summary: "Uma criança na área pública.", people: [person] }, profile);
  assert.equal(valid.people[0].apparentAgeGroup, "child");
  assert.ok(valid.tags.includes("probable_child"));
  assert.equal(valid.requiresReview, true);
  const mixed = normalizeLingAgeScope({ ...event, summary: "Criança no público e criança atrás do balcão.", people: [person, { ...person, localTrackId: "P2", role: "staff", zoneIds: [staffId] }] }, profile);
  assert.ok(mixed.tags.includes("probable_child"));
  assert.equal(mixed.people[1].apparentAgeGroup, "unknown");
  assert.ok(!mixed.summary.includes("criança"));
  profile.zones.push({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Restrita", type: "restricted", personRoleHint: "none", description: "Restrita", polygon });
  assert.equal(normalizeLingAgeScope({ ...event, people: [{ ...person, zoneIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }] }, profile).people[0].apparentAgeGroup, "unknown");
  profile.monitoringGoals = [];
  assert.equal(normalizeLingAgeScope({ ...event, people: [person] }, profile).people[0].apparentAgeGroup, "unknown");
});

test("Ling rejects history-inferred opening while preserving current static state", async () => {
  const { normalizeLingEvent } = await import("../src/vision/ling-event-rules");
  const frames = [input().frames[0], { ...input().frames[0], label: "end" as const, capturedAt: "2026-10-26T10:01:00Z", imageUrl: "data:image/jpeg;base64,ZW5k" }];
  const state = { entityId: "77777777-7777-4777-8777-777777777777", observedState: "open", previousVisibleState: "closed", transitionVisible: true,
    persistenceVisible: false, description: "Abertura aberta, permitindo passagem.", frameLabels: ["peak", "end"], visibility: "clear", confidence: 0.95,
    limitations: ["Estado anterior 'closed' baseado em contexto operacional recente; não diretamente observado nos quadros atuais."] };
  const result = normalizeLingEvent({ ...event, stateObservations: [state] }, frames, [state.entityId]);
  assert.equal(result.stateObservations[0].observedState, "open");
  assert.equal(result.stateObservations[0].previousVisibleState, null);
  const snapshot = normalizeLingEvent({ ...event, stateObservations: [{ ...state, transitionVisible: false }] }, frames, [state.entityId]);
  assert.equal(snapshot.stateObservations[0].previousVisibleState, null);
  assert.equal(snapshot.stateObservations[0].observedState, "open");
  assert.equal(result.stateObservations[0].transitionVisible, false);
  assert.equal(result.requiresReview, true);
  const dynamic = normalizeLingEvent({ ...event, stateObservations: [{ ...state, observedState: "closing", frameLabels: ["peak"] }] }, [frames[0]], [state.entityId]);
  assert.equal(dynamic.stateObservations[0].observedState, "unknown");
});

test("guarded Ling marker receives one selective verification even when marker is present", async () => {
  const { analyzeEventThroughGateway } = await import("../src/vision/inference-gateway");
  const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "DEEPINFRA_API_KEY", "MONITORIA_VIP_VISION_MODEL"] as const;
  const previous = names.map(name => process.env[name]); const oldFetch = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-only-key", DEEPINFRA_API_KEY: "test-only-key", MONITORIA_VIP_VISION_MODEL: VIP_LING_MODEL });
  const sample = input(); const id = "77777777-7777-4777-8777-777777777777";
  sample.profile.visualEntities = [{ id, name: "Porta", type: "access_barrier", polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], stateDefinitions: [{ state: "open", description: "Aberta" }, { state: "closed", description: "Fechada" }], primaryOperationalMarker: true, minConfidence: 0.8, reliability: "medium" }];
  sample.frames = [{ ...sample.frames[0], label: "start", imageUrl: "data:image/jpeg;base64,c3RhcnQ=" }, { ...sample.frames[0], label: "end", capturedAt: "2026-10-26T10:01:00Z" }];
  let calls = 0, reservations = 0;
  globalThis.fetch = async (url) => {
    const path = String(url); const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
    if (path.includes("/rpc/acquire")) return json({ allowed: true, decision: "closed", permit_id: "permit" });
    if (path.includes("/rpc/settle")) return json(true);
    if (path.includes("supabase.co")) return json({ id: "vip-project" });
    calls++;
    const state = { entityId: id, observedState: "closed", previousVisibleState: "open", transitionVisible: true, persistenceVisible: false, description: "Porta fechada.", frameLabels: calls === 1 ? ["end"] : ["start", "end"], visibility: "clear", confidence: 0.95, limitations: [] };
    return lingStreamResponse({ id: `verification-${calls}`, choices: [{ message: { content: JSON.stringify({ ...event, stateObservations: [state] }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } });
  };
  try {
    const result = await analyzeEventThroughGateway(sample, "intensive", { allowVerification: async () => { reservations++; return true; } });
    assert.equal(calls, 2); assert.equal(reservations, 1);
    assert.equal(result.attempts[0].event.stateObservations[0].observedState, "closed");
    assert.equal(result.attempts[0].event.stateObservations[0].transitionVisible, false);
    assert.equal(result.final.event.stateObservations[0].transitionVisible, true);
    assert.equal(result.verified, true);
  } finally { globalThis.fetch = oldFetch; names.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; }); }
});
