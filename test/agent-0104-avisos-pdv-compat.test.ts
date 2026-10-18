import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { sendHeartbeat, startCaptureSession } from "../agent/src/api";
import { getReportedRuntimeVersion, enableV104RuntimeVersion, setInstallationSigner } from "../agent/src/v104/signer-state";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { verifyInstallationHttpRequest } from "../src/lib/agent-proof-request";

const agentId = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const cameraId = "6bdee034-aa10-4ef7-8480-9f0aeaa03411";
const agentBase = "https://monitoria.cam";

test("v104 reports true version to operational heartbeat before PoP enrollment and to camera session", async () => {
  const savedFetch = globalThis.fetch;
  const seen: Request[] = [];
  setInstallationSigner(null);
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push(req);
      const payload = req.url.includes("heartbeat")
        ? { ok: true, agentId, serverTime: "2026-10-18T12:00:00.000Z" }
        : { ok: true, action: "started", sessionId: "56a48f26-3c80-4a54-956d-b3db69b31a84", startedAt: "2026-10-18T12:00:00.000Z" };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    // This test must exercise the actual executable bootstrap identity, not
    // assume successful initial server enrollment to report its version.
    enableV104RuntimeVersion();
    assert.equal(getReportedRuntimeVersion(), "1.0.4");
    await sendHeartbeat(agentBase, "dummy-token", {
      version: "1.0.3", queuedEvents: 2,
      metadata: { camerasWithBacklog: 2, rtspReconnectsTotal: 3, eventsSentTotal: 6 },
    });
    await startCaptureSession(agentBase, "dummy-token", cameraId, {
      agentVersion: "1.0.3", profileVersion: 2, captureIntervalSeconds: 2,
    });
    assert.equal(seen.length, 2);
    const heartbeat = await seen[0]!.json() as Record<string, any>;
    const session = await seen[1]!.json() as Record<string, any>;
    assert.equal(heartbeat.version, "1.0.4");
    assert.equal(heartbeat.queuedEvents, 2);
    assert.equal(heartbeat.metadata.camerasWithBacklog, 2);
    assert.equal(heartbeat.metadata.rtspReconnectsTotal, 3);
    assert.equal(session.metadata.agentVersion, "1.0.4");
    assert.equal(session.metadata.profileVersion, 2);
    assert.equal(session.metadata.captureIntervalSeconds, 2);
    assert.equal(session.action, "start");
    assert.ok(Number.isFinite(Date.parse(session.startedAt)));
    assert.match(session.startedAt, /Z$/);
  } finally {
    globalThis.fetch = savedFetch;
    setInstallationSigner(null);
  }
});

test("v104 signed heartbeat and capture session preserve same version and valid PoP", async () => {
  const savedFetch = globalThis.fetch;
  const keys = generateInstallationIdentity();
  const requests: Request[] = [];
  setInstallationSigner({ agentId, keyId: keys.keyId, privateKeyPem: keys.privateKeyPem });
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      requests.push(req);
      return new Response(JSON.stringify({
        ok: true, sessionId: "56a48f26-3c80-4a54-956d-b3db69b31a84", agentId,
        serverTime: new Date().toISOString(),
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    await sendHeartbeat(agentBase, "dummy-token", { version: "1.0.3", queuedEvents: 0 });
    await startCaptureSession(agentBase, "dummy-token", cameraId, { agentVersion: "1.0.3" });
    const registered = { agentId, keyId: keys.keyId, publicKeyPem: keys.publicKeyPem };
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(await verifyInstallationHttpRequest(request, registered, async () => true), true);
    }
    assert.equal((await requests[0]!.clone().json() as { version: string }).version, "1.0.4");
    assert.equal((await requests[1]!.clone().json() as { metadata: {agentVersion: string} }).metadata.agentVersion, "1.0.4");
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = savedFetch;
  }
});

test("Avisos and PDV receive existing event-camera semantics; Agent does not own outbound channels", async () => {
  const submit = await readFile(new URL("../agent/src/v102/api.ts", import.meta.url), "utf8");
  const versioned = await readFile(new URL("../agent/src/v103/service-runtime.ts", import.meta.url), "utf8");
  const alerts = await readFile(new URL("../src/avisos/rule-catalog.ts", import.meta.url), "utf8");
  assert.match(submit, /eventId: event\.eventId/);
  assert.match(submit, /startedAt: event\.startedAt/);
  assert.match(submit, /endedAt: event\.endedAt/);
  assert.match(submit, /sessionId,/);
  assert.match(submit, /frames: prepared\.frames/);
  assert.match(versioned, /prioritizeEventV103\(enriched\)/);
  assert.match(versioned, /await this\.queue\.enqueue\(/);
  assert.match(alerts, /camera_offline/);
  assert.match(alerts, /agent_offline/);
  assert.match(alerts, /analysis_failing/);
  assert.match(alerts, /object_removed/);
  const v104 = await readFile(new URL("../agent/src/v104/service-runtime.ts", import.meta.url), "utf8");
  assert.doesNotMatch(v104, /twilio|apibrasil|onesignal|meta\.whatsapp|pdvlegal/i,
    "v104 must not embed privileged provider or POS credentials");
});
