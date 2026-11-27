import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { gridRects } from "../agent/src/vip-mosaic/layout";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence";
import { openValidationLedger, simulatorUuid } from "../tools/vip-mosaic-simulator/validation-ledger";

test("deduplicates evidence, preserves the grouped receipt and discards results if rights are revoked during analysis", async () => {
  const layout = {
    groupId: "g", revision: "layout", windowId: "w", width: 640, height: 360,
    tiles: gridRects(3, 4).map((rect, i) => ({ rect, cameraId: `cam-${i}`, sourceId: `src-${i}` })),
  };
  const groupId = simulatorUuid(layout.groupId);
  const cameraId = simulatorUuid(layout.tiles[0]!.cameraId);
  let revoke = false;
  let calls = 0;
  let outcomeUnknown = false;
  const ledger = await openValidationLedger({
    layouts: [layout], cameraLimit: 12, callCap: 3,
    prepare: ({ callId }) => async (batch) => async () => {
      calls++;
      if (outcomeUnknown) throw new Error("unknown_provider_outcome");
      if (revoke) await ledger.setCameraMonitoring(cameraId, false);
      return {
        receipt: { organizationId: ledger.organizationId, groupId, callId, providerResponseId: callId,
          provider: "fixture", model: "fixture", latencyMs: 1, usage: null, measuredCostMicrosUsd: null },
        payload: { cameras: batch.map(({ slot }) => ({ slot, event: {
          schemaVersion: "1.5", headline: "Sem mudança relevante", primaryEventType: "no_relevant_change",
          summary: "Cena sintética permaneceu estável.", observations: [], people: [], vehicles: [], objects: [],
          stateObservations: [], sessionSignals: [], entityRelations: [], sceneComplexity: EmptySceneComplexity,
          zoneIds: [], tags: [], confidence: 0.9, requiresReview: false, reviewReasons: [],
        } })) },
      };
    },
  });
  try {
    const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: "green" } }).jpeg().toBuffer();
    const startsAtMs = Date.now() - 1_000;
    const endsAtMs = startsAtMs + 1_000;
    const frames = [{ capturedAtMs: endsAtMs - 100, imageBase64: image.toString("base64") }];
    const batch = { batchId: randomUUID(), groupId, revision: ledger.revision(groupId),
      events: [{ cameraId, eventId: randomUUID(), startsAtMs, endsAtMs, frames }] };
    await assert.rejects(ledger.submit({ ...batch, events: [{ ...batch.events[0]!, cameraId: cameraId.toUpperCase() }] }),
      /vip_invalid_evidence/);
    assert.equal(calls, 0);
    assert.equal(await ledger.submit(batch), "analyzed");
    assert.equal((await ledger.results(batch.batchId))?.length, 1);
    assert.equal((await ledger.expireAnalysis(batch.batchId))?.resultsCleared, 1);
    assert.equal(await ledger.results(batch.batchId), null);
    assert.equal(await ledger.submit(batch), "analyzed");
    assert.equal(calls, 1);

    revoke = true;
    const changed = { ...batch, batchId: randomUUID(), events: [{ cameraId, eventId: randomUUID(), startsAtMs, endsAtMs, frames }] };
    await assert.rejects(ledger.submit(changed), /vip_backend_unavailable/);
    assert.equal(await ledger.results(changed.batchId), null);
    await assert.rejects(ledger.submit(changed), /vip_request_denied/);
    await ledger.setCameraMonitoring(cameraId, true);
    assert.equal(await ledger.submit(changed), "needs_review");
    assert.equal(calls, 2);
    assert.deepEqual(await ledger.submissionOverview(), { analyzed: 1, needs_review: 1 });
    assert.equal(Number((await ledger.overview())?.calls_recorded), 2);

    outcomeUnknown = true;
    const uncertain = { ...changed, batchId: randomUUID(), events: [{ ...changed.events[0]!, eventId: randomUUID() }] };
    await assert.rejects(ledger.submit(uncertain), /vip_backend_unavailable/);
    assert.equal(await ledger.submit(uncertain), "awaiting_result");
    await ledger.ageReservation(uncertain.batchId);
    assert.equal(await ledger.submit(uncertain), "needs_review");
    assert.equal(calls, 3);
    assert.equal(Number((await ledger.overview())?.calls_recorded), 2);

  } finally {
    await ledger.close();
  }
});
