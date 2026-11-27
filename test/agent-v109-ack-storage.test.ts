import assert from "node:assert/strict";
import test from "node:test";
import { isConfirmedClipAckV109 } from "../agent/src/v103/clip-ack.js";
import { storageHealthV103 } from "../agent/src/v103/storage-health.js";

test("only matching durable acknowledgements release local clip evidence", () => {
  const request = { requestId: "request", assetId: "asset" };
  const ok = { ok: true, ...request };
  assert.equal(isConfirmedClipAckV109(ok, request), true);
  assert.equal(isConfirmedClipAckV109({ ...ok, duplicate: true }, request), true);
  for (const result of [
    null, {}, { ok: true }, { ...ok, ok: false },
    { ...ok, retryScheduled: true }, { ...ok, integrityRejected: true },
    { ...ok, requestId: "other" }, { ...ok, assetId: "other" },
  ]) assert.equal(isConfirmedClipAckV109(result, request), false);
});

test("unknown budget is not zero and real disk pressure remains protected", () => {
  const gb = 1024 ** 3;
  const healthy = storageHealthV103(152 * gb, null);
  assert.equal(healthy.videoCaptureSuspended, false);
  assert.equal(healthy.videosAtRisk, false);
  assert.equal(storageHealthV103(152 * gb, 0).videoCaptureSuspended, true);
  assert.equal(storageHealthV103(3 * gb, null).videoCaptureSuspended, true);
  assert.equal(storageHealthV103(null, null).level, "unknown");
  assert.equal(storageHealthV103(5 * gb, 10 * gb).videosAtRisk, true);
  assert.equal(storageHealthV103(15 * gb, 10 * gb).level, "normal");
});
