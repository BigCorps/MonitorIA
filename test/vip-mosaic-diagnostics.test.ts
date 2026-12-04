import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../agent/src/v104/request-proof";
import { receiveVipMosaicDiagnostics, VIP_MOSAIC_DIAGNOSTICS_PATH } from "../src/lib/vip-mosaic-diagnostics";

test("installation-signed diagnostics are scoped, reject replay, and contain no images", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const agentId = randomUUID(), groupId = randomUUID(), revision = randomUUID(), cameraId = randomUUID();
  const keyId = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  const key = { agentId, keyId, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
  const signer = { agentId, keyId, privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const target = "http://127.0.0.1" + VIP_MOSAIC_DIAGNOSTICS_PATH;
  const nonces = new Set<string>();
  let writes = 0;
  const backend = {
    async key(id: string) { return id === agentId ? key : null; },
    async authorize(proof: { nonce: string }, group: string, draft: string) {
      if (nonces.has(proof.nonce) || group !== groupId || draft !== revision) return null;
      nonces.add(proof.nonce);
      return { organizationId: "pilot", cameraIds: [cameraId] };
    },
    async record(organization: string) { assert.equal(organization, "pilot"); writes++; return true; },
  };
  const report = {
    version: "1.0.0-rc.5", groupId, revision, observing: true, revoked: false,
    reconfirm: false, gpu: "warp", received: 18, processed: 17, dropped: 1,
    lastFrameAgeMs: 200, segmentsStarted: 2, segmentsCompleted: 1, quietSegments: 0, clipsRendered: 1,
    segmentsDiscarded: { unavailable: 0, gap: 0, processing: 0, backlog: 0 },
    cameraSamples: [{ cameraId, status: "available", motionPercent: 3.8 }],
    tileMetrics: { [cameraId]: { anchorDistance: 0.23, competitorDistance: 1,
      temporalDistance: null, consecutiveUnverified: 1, reason: "reference_distance" } },
    pendingBatches: 1, requestsFailed: 0, eventsDelivered: 0, lastDeliveredAtMs: null,
    residentBytes: 1, cpuMicroseconds: 0, freeDiskBytes: null, processingFailed: false, deliveryFailed: false,
  };
  function request(input: object) {
    const body = JSON.stringify(input);
    const proof = signInstallationHttpRequest(signer, "POST", target, body);
    return () => new Request(target, { method: "POST", body,
      headers: { "x-monitoria-installation-proof": encodeInstallationProofHeader(proof) } });
  }
  const signed = request(report);
  assert.equal((await receiveVipMosaicDiagnostics(signed(), backend)).status, 200);
  assert.equal((await receiveVipMosaicDiagnostics(signed(), backend)).status, 403);
  assert.equal((await receiveVipMosaicDiagnostics(request({ ...report, groupId: randomUUID() })(), backend)).status, 403);
  assert.equal((await receiveVipMosaicDiagnostics(request({ ...report, cameraSamples: [
    { ...report.cameraSamples[0]!, cameraId: randomUUID() },
  ] })(), backend)).status, 403);
  assert.equal((await receiveVipMosaicDiagnostics(request({ ...report, image: "not accepted" })(), backend)).status, 400);
  assert.equal((await receiveVipMosaicDiagnostics(request({ ...report, tileMetrics: {
    [randomUUID()]: Object.values(report.tileMetrics)[0],
  } })(), backend)).status, 403);
  assert.equal(writes, 1);
});
