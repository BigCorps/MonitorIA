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
    invokeOnce: async () => { steps.push("provider"); return { payload: { cameras: [{ slot: "C01", event }] }, receipt }; },
    recordReceipt: async () => { steps.push("receipt"); },
    recordResults: async () => { steps.push("results"); },
  };
  await assert.rejects(executeMosaicVisionBatch(input), /incomplete/);
  assert.equal(await executeMosaicVisionBatch(input), "not_reserved");
  assert.deepEqual(steps, ["provider", "receipt"]);
});
