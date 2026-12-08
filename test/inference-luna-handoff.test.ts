import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  executeInferenceLunaHandoff, inferenceLunaIntent, inferenceLunaKey, type LunaCompletion, type TrustedLunaHandoff,
} from "../src/vision/inference-luna-handoff";

const org = "07954b7f-0422-46eb-bd47-07b0ad41e35b";
const camera = "18354582-04b0-45a2-b045-877bbb3b8064";
const event = "3e307fec-e55e-48d8-aa7a-c7bacfc53b13";
const job = "610166a5-4225-4324-aae9-98ab3eb69cd0";
const enabled = { MONITORIA_INFERENCE_LUNA_ENABLED: "1", MONITORIA_INFERENCE_LUNA_ORGANIZATION_ID: org };
function fixture() {
  const trusted: TrustedLunaHandoff = { organizationId: org, cameraId: camera, eventId: event, analysisJobId: job,
    installationId: "i", hostId: "h", vmId: null, mediaConsent: true, source: "live_agent", publishedRevision: 2,
    stillAuthorized: async () => true };
  const ref = { requestId: "window-a", frameId: "frame-1" };
  const packet = {
    schemaVersion: "monitoria-luna-review/1", organizationId: org, cameraId: camera, eventId: event,
    eventRevision: 2, idempotencyKey: inferenceLunaKey(trusted), reason: "category_unqualified", evidenceAnchors: [ref],
    context: { firstAt: "2026-12-07T12:00:00Z", lastAt: "2026-12-07T12:00:05Z",
      coverage: { mode: "sampled", gaps: [] as string[] }, observedPeoplePeak: 1, observedVehiclesPeak: null,
      visualCorroboration: {}, omittedFacts: 0, facts: [] },
  };
  const jpeg = Uint8Array.from([255,216,70,255,217]);
  const frames = [{ ...ref, jpeg, organizationId: org, cameraId: camera, eventId: event, analysisJobId: job,
    capturedAt: "2026-12-07T12:00:02Z", expiresAt: "2026-12-08T00:00:00Z",
    sha256: createHash("sha256").update(jpeg).digest("hex") }];
  let reserved = false;
  const calls = { resolve: 0, dispatch: 0, finish: [] as LunaCompletion[] };
  const io = {
    clock: () => Date.parse("2026-12-07T12:01:00Z"),
    resolve: async () => { calls.resolve++; return frames; },
    ledger: { reserve: async () => {
      if (reserved) return { state: "duplicate" } as const;
      reserved = true;
      return { state: "reserved", attemptId: "attempt" } as const;
    }, finish: async (_attempt: string, result: LunaCompletion) => { calls.finish.push(result); } },
    dispatch: async () => {
      calls.dispatch++;
      return { responseId: "resp_local", result: {}, latencyMs: 120,
        usage: { inputTokens: 300, cachedInputTokens: 100, outputTokens: 50, reasoningTokens: 0, totalTokens: 350 } };
    },
  };
  return { trusted, packet, frames, calls, io };
}

test("the new dispatch defaults to off and rejects non-authorized scope before resolution", async () => {
  const { packet, trusted, io, calls } = fixture();
  assert.deepEqual(await executeInferenceLunaHandoff(packet, trusted, io, {}), { state: "disabled" });
  assert.deepEqual(await executeInferenceLunaHandoff({ ...packet, cameraId: event }, trusted, io, enabled),
    { state: "scope_rejected" });
  assert.deepEqual(await executeInferenceLunaHandoff({ ...packet, eventRevision: 3 }, trusted, io, enabled),
    { state: "scope_rejected" });
  assert.equal(calls.resolve, 0);
  assert.equal(calls.dispatch, 0);
});

test("partial coverage, bad hashes and expired evidence require independent review", async () => {
  const { packet, trusted, io, calls, frames } = fixture();
  packet.context.coverage.gaps.push("capture_gap");
  assert.deepEqual(await executeInferenceLunaHandoff(packet, trusted, io, enabled), { state: "evidence_review_required" });
  packet.context.coverage.gaps.pop();
  frames[0].sha256 = "f".repeat(64);
  assert.deepEqual(await executeInferenceLunaHandoff(packet, trusted, io, enabled), { state: "evidence_review_required" });
  assert.equal(calls.dispatch, 0);
});

test("local overload can use original Agent frames while preserving the local coverage gap", async () => {
  const { packet, trusted, io, calls } = fixture();
  packet.context.coverage.gaps.push("overload");
  assert.equal((await executeInferenceLunaHandoff(packet, trusted, io, enabled)).state, "evidence_review_required");
  const capacityPacket = { ...packet, reason: "overload" };
  const dispatch: typeof io.dispatch = async () => io.dispatch();
  assert.equal((await executeInferenceLunaHandoff(capacityPacket, trusted, { ...io,
    dispatch: async input => {
      assert.deepEqual(input.packet.context.coverage.gaps, ["overload"]);
      return dispatch();
    },
  }, enabled)).state, "inconclusive");
  assert.equal(calls.dispatch, 1);
});

test("concurrent requests share one reservation, retain provider usage and abstain on invalid JSON", async () => {
  const { packet, trusted, io, calls } = fixture();
  const results = await Promise.all([
    executeInferenceLunaHandoff(packet, trusted, io, enabled),
    executeInferenceLunaHandoff({ ...packet, eventRevision: 3 }, { ...trusted, publishedRevision: 3 }, io, enabled),
  ]);
  assert.deepEqual(results.map(row => row.state).sort(), ["duplicate", "inconclusive"]);
  assert.equal(calls.dispatch, 1);
  assert.equal(calls.finish[0].usage?.inputTokens, 300);
  assert.equal(calls.finish[0].result, null);
});

test("provider failure remains ambiguous and blocks automatic resend", async () => {
  const { packet, trusted, io, calls } = fixture();
  const dispatch = async () => { calls.dispatch++; throw Error("private credential and path"); };
  assert.equal((await executeInferenceLunaHandoff(packet, trusted, { ...io, dispatch }, enabled)).state, "ambiguous");
  assert.equal((await executeInferenceLunaHandoff(packet, trusted, { ...io, dispatch }, enabled)).state, "duplicate");
  assert.equal(calls.dispatch, 1);
  assert.equal(calls.finish[0].pricing, null);
  assert.equal(inferenceLunaIntent("category_unqualified"), "semantic");
  assert.equal(inferenceLunaIntent("capacity_insufficient"), "capacity");
});

test("revocation at dispatch aborts the reserved operation without provider usage", async () => {
  const { packet, trusted, io, calls } = fixture();
  let callsToAuthorization = 0;
  const revoked = { ...trusted, stillAuthorized: async () => ++callsToAuthorization < 3 };
  assert.equal((await executeInferenceLunaHandoff(packet, revoked, io, enabled)).state, "aborted");
  assert.equal(calls.dispatch, 0);
  assert.equal(calls.finish[0].responseId, null);
});

test("shared references remain disabled outside explicitly isolated mode",async()=>{const {trusted,packet,io,calls}=fixture();assert.deepEqual(await executeInferenceLunaHandoff(packet,{...trusted,referenceOnly:true},io,enabled),{state:"scope_rejected"});assert.equal(calls.dispatch,0);});

test("reference-only review preserves local gaps and forces separate sample mode",async()=>{const {trusted,packet,io,calls,frames}=fixture();const jpeg=Uint8Array.from([255,216,71,255,217]);const second={...frames[0],frameId:"frame-2",capturedAt:"2026-12-07T12:00:03Z",jpeg,sha256:createHash("sha256").update(jpeg).digest("hex")};frames.push(second);packet.evidenceAnchors.push({requestId:second.requestId,frameId:second.frameId});packet.context.coverage.gaps.push("capture_gap");const env={...enabled,MONITORIA_INFERENCE_HOMOLOG_ONLY:"1",VERCEL_ENV:"preview",MONITORIA_INFERENCE_SHARED_REFERENCE_LUNA:"1"};const result=await executeInferenceLunaHandoff(packet,{...trusted,referenceOnly:true},{...io,dispatch:async input=>{assert.equal(input.referenceOnly,true);assert.deepEqual(input.packet.context.coverage.gaps,["capture_gap"]);return io.dispatch();}},env);assert.equal(result.state,"inconclusive");assert.equal(calls.dispatch,1);});
