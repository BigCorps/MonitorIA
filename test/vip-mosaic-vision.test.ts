import assert from "node:assert/strict";
import test from "node:test";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence";
import { allocateMosaicVisionCost, executeMosaicVisionBatch, mosaicBatchSizes, planMosaicVisionBatches, validateMosaicVisionResponse } from "../src/vision/vip-mosaic";

const cameras = Array.from({ length: 24 }, (_, index) => `camera-${index + 1}`);
const scope = { organizationId: "org", groupId: "group", cameraIds: new Set(cameras) };
const candidates = cameras.map((cameraId) => ({
  organizationId: "org", groupId: "group", cameraId, eventId: `event-${cameraId}`,
  frames: [{ mediaRef: `frame-${cameraId}`, capturedAtMs: 1_000, bytes: 100 }],
}));
const event = {
  schemaVersion: "1.5", headline: "Sem mudança relevante", primaryEventType: "no_relevant_change",
  summary: "Cena sintética permaneceu estável.", observations: [], people: [], vehicles: [], objects: [],
  stateObservations: [], sessionSignals: [], entityRelations: [], sceneComplexity: EmptySceneComplexity,
  zoneIds: [], tags: [], confidence: 0.9, requiresReview: false, reviewReasons: [],
};
const plan = { maximumCameras: 24 as const, maximumFrames: 24, maximumBytes: 2_400 };
const receipt = {
  organizationId: "org", groupId: "group", callId: "call", provider: "fixture",
  model: "fixture", latencyMs: 100, usage: null, measuredCostMicrosUsd: 11,
};

test("partitions only authorized cameras for the supported group sizes and enforces image and byte limits", () => {
  for (const maximumCameras of mosaicBatchSizes) {
    const groups = planMosaicVisionBatches(scope, candidates, { ...plan, maximumCameras });
    assert.ok(groups.every((group) => group.length <= maximumCameras));
    assert.equal(groups.flat().length, 24);
    assert.equal(groups.length, Math.ceil(24 / maximumCameras));
  }
  assert.equal(planMosaicVisionBatches(scope, candidates, { ...plan, maximumBytes: 330 })[0]!.length, 3);
  assert.throws(() => planMosaicVisionBatches(scope, [{ ...candidates[0]!, organizationId: "other" }], plan), /outside_scope/);
  const duplicateImage = { ...candidates[1]!, frames: candidates[0]!.frames };
  assert.throws(() => planMosaicVisionBatches(scope, [candidates[0]!, duplicateImage], plan), /invalid_evidence/);
});

test("uses server-owned identifiers even when the provider reverses slots and refuses missing or unexpected slots", () => {
  const [batch] = planMosaicVisionBatches(scope, candidates.slice(0, 2), plan);
  assert.ok(batch);
  const reply = [{ slot: "C02", event }, { slot: "C01", event }];
  const result = validateMosaicVisionResponse(batch, { cameras: reply });
  assert.deepEqual(result.map((row) => [row.cameraId, row.eventId]), [["camera-1", "event-camera-1"], ["camera-2", "event-camera-2"]]);
  assert.throws(() => validateMosaicVisionResponse(batch, { cameras: reply.slice(0, 1) }), /incomplete/);
  assert.throws(() => validateMosaicVisionResponse(batch, { cameras: [reply[0], reply[0]] }), /incomplete/);
  assert.throws(() => validateMosaicVisionResponse(batch, { cameras: [reply[0], { slot: "C03", event }] }), /unexpected_slot/);
  const cost = allocateMosaicVisionCost(batch, receipt);
  assert.equal(cost.allocations.reduce((sum, row) => sum + row.attributedCostMicrosUsd!, 0), 11);
  assert.ok(allocateMosaicVisionCost(batch, { ...receipt, measuredCostMicrosUsd: null }).allocations.every((row) => row.attributedCostMicrosUsd === null));
});

test("records the call before handling an invalid provider response and never repeats a reserved call", async () => {
  const [batch] = planMosaicVisionBatches(scope, candidates.slice(0, 2), plan);
  assert.ok(batch);
  const steps: string[] = [];
  let reserved = false;
  const input = {
    batch, callId: "call",
    reserve: async () => {
      if (reserved) return false;
      reserved = true;
      return true;
    },
    prepare: async () => async () => { steps.push("provider"); return { payload: { cameras: [{ slot: "C01", event }] }, receipt }; },
    recordReceipt: async () => { steps.push("receipt"); },
    recordResults: async () => { steps.push("results"); },
  };
  await assert.rejects(executeMosaicVisionBatch({ ...input, prepare: async () => { throw new Error("invalid_image"); } }), /invalid_image/);
  assert.equal(reserved, false);
  await assert.rejects(executeMosaicVisionBatch(input), /incomplete/);
  assert.equal(await executeMosaicVisionBatch(input), "not_reserved");
  assert.deepEqual(steps, ["provider", "receipt"]);
});

test("routes cropped evidence to each configured provider and retains receipts for incomplete replies", async () => {
  const { default: OpenAI } = await import("openai");
  const { default: sharp } = await import("sharp");
  const { createMosaicVisionPreparer } = await import("../src/vision/vip-mosaic-provider");
  const { VIP_LING_MODEL } = await import("../src/ai/model-policy");
  const frame = await sharp({ create: { width: 16, height: 16, channels: 3, background: "green" } }).jpeg().toBuffer();
  const [batch] = planMosaicVisionBatches(scope, candidates.slice(0, 2).map((candidate) => ({
    ...candidate, frames: [{ ...candidate.frames[0]!, bytes: frame.length }],
  })), { ...plan, maximumBytes: frame.length * 2 });
  assert.ok(batch);

  const previous = process.env.MONITORIA_VIP_VISION_MODEL;
  try {
    for (const provider of ["openai", "deepinfra"]) {
      process.env.MONITORIA_VIP_VISION_MODEL = provider === "deepinfra" ? VIP_LING_MODEL : "";
      const requests: { path: string; body: Record<string, unknown> }[] = [];
      const client = new OpenAI({
        apiKey: "fixture",
        baseURL: "https://provider.invalid/v1",
        fetch: async (url, init) => {
          requests.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
          const response = provider === "deepinfra"
            ? { id: "fixture-deepinfra", choices: [{ finish_reason: "length", message: { content: "{" } }],
              usage: { prompt_tokens: 90, completion_tokens: 10, total_tokens: 100 } }
            : { id: "fixture-openai", object: "response", status: "completed", output: [{ type: "message", content: [{
              type: "output_text", text: JSON.stringify({ cameras: [{ slot: "C01", event }, { slot: "C02", event }] }),
            }] }], usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 } };
          return new Response(JSON.stringify(response), { headers: { "content-type": "application/json" } });
        },
      });
      const reads: string[] = [];
      const prepare = createMosaicVisionPreparer({ client, callId: "internal", loadEvidence: async (source) => {
        assert.equal(source.organizationId, "org");
        assert.equal(source.groupId, "group");
        assert.equal(source.mediaRef, `frame-${source.cameraId}`);
        reads.push(source.cameraId);
        return frame;
      } });

      await assert.rejects(prepare([{ ...batch[0]!, frames: [{ ...batch[0]!.frames[0]!, bytes: 2 ** 23 }] }]), /image_limit/);
      assert.equal(reads.length, 0);
      assert.equal(requests.length, 0);
      const invoke = await prepare(batch);
      assert.equal(requests.length, 0);
      const result = await invoke();
      await assert.rejects(invoke(), /already_dispatched/);
      assert.deepEqual(reads, ["camera-1", "camera-2"]);
      assert.equal(result.receipt.provider, provider);
      assert.equal(result.receipt.providerResponseId, `fixture-${provider}`);
      assert.equal(result.receipt.measuredCostMicrosUsd, null);
      assert.equal(result.receipt.usage?.totalTokens, 100);
      assert.equal(requests.length, 1);
      assert.equal(requests[0]!.path, provider === "deepinfra" ? "/v1/chat/completions" : "/v1/responses");
      const payload = JSON.stringify(requests[0]!.body);
      assert.match(payload, /data:image\/jpeg;base64,/);
      assert.doesNotMatch(payload, /event-camera|frame-camera|camera-1/);
      if (provider === "deepinfra") assert.equal(result.payload, null);
      else {
        assert.equal(requests[0]!.body.store, false);
        assert.equal(validateMosaicVisionResponse(batch, result.payload).length, 2);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.MONITORIA_VIP_VISION_MODEL;
    else process.env.MONITORIA_VIP_VISION_MODEL = previous;
  }
});
