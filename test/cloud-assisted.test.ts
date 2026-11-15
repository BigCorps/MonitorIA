import test from "node:test";
import assert from "node:assert/strict";
import {
  requestSchema,
  operationSchema,
  publicRequest,
  capabilities,
} from "../src/cloud-assisted/contract.js";
import {
  isPublicAddress,
  pinPublicTarget,
} from "../src/cloud-assisted/network.js";
import { provisioningPlan } from "../src/cloud-assisted/provisioning.js";
const id = "00000000-0000-4000-8000-000000000001";
test("strict contract rejects secrets, arbitrary metadata, fake state and organization IDs", () => {
  const input = { siteId: id, mode: "cloud_assisted", protocol: "rtsp" };
  assert.equal(requestSchema.safeParse(input).success, true);
  for (const extra of [
    { password: "secret" },
    { url: "rtsp://u:p@127.0.0.1" },
    { metadata: {} },
    { organizationId: id },
    { state: "pronto" },
  ])
    assert.equal(
      requestSchema.safeParse({ ...input, ...extra }).success,
      false,
    );
  assert.equal(
    operationSchema.safeParse({ action: "pronto", revision: 0 }).success,
    false,
  );
  assert.deepEqual(capabilities.homologatedProtocols, []);
  assert.equal(capabilities.automaticProvisioning, false);
});
test("readiness fails closed on disconnect, mismatched agent and missing entitlement", () => {
  const row = {
    id,
    state: "pronto",
    agent_id: id,
    camera_id: id,
    reason: "ready",
    password: "never-serialize",
  };
  assert.equal(publicRequest(row, null, null).state, "validando");
  assert.equal(
    publicRequest(row, { ready: true, agentId: "other" }, null).readiness.ready,
    false,
  );
  const ready = publicRequest(
    row,
    { ready: true, agentId: id },
    null,
    "2026-11-15T00:00:00Z",
  );
  assert.equal(ready.state, "pronto");
  assert.equal(ready.entitlement.monitoringAllowed, false);
  assert.equal(
    publicRequest(
      row,
      { ready: true, agentId: id },
      { monitoring_allowed: true, access_source: "subscription" },
    ).entitlement.monitoringAllowed,
    true,
  );
  assert.ok(!JSON.stringify(ready).includes("never-serialize"));
});
test("rejects reserved IPs, metadata, IPv4 encodings, mapped IPv6 and transition ranges", async () => {
  for (const address of [
    "0.0.0.0",
    "10.1.2.3",
    "100.100.100.200",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.1.1",
    "192.168.1.1",
    "192.0.0.9",
    "192.0.2.1",
    "198.19.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:0808:0808::",
    "2001:db8::1",
    "fc00::1",
    "fe80::1%eth0",
    "3fff::1",
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const target of [
    "rtsp://2130706433/live",
    "rtsp://0x7f000001/live",
    "rtsp://0177.0.0.1/live",
    "rtsp://[::1]/live",
    "http://8.8.8.8/",
    "rtsp://u:secret@8.8.8.8/live",
    "rtsp://8.8.8.8/live?password=secret",
    "rtsp://8.8.8.8:80/live",
  ])
    await assert.rejects(() => pinPublicTarget(target), /target_rejected/);
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});
test("pins all DNS answers, rejects mixed records and revalidates on reconnection", async () => {
  let calls = 0;
  const resolve = async () => [
    ++calls === 1
      ? { address: "8.8.8.8", family: 4 }
      : { address: "127.0.0.1", family: 4 },
  ];
  const pinned = await pinPublicTarget("rtsp://camera.example/live", resolve);
  assert.deepEqual(pinned.addresses, ["8.8.8.8"]);
  assert.equal(pinned.redirectsAllowed, false);
  await assert.rejects(
    () => pinPublicTarget("rtsp://camera.example/live", resolve),
    /target_rejected/,
  );
  await assert.rejects(
    () =>
      pinPublicTarget("rtmp://camera.example/live", async () => [
        { address: "8.8.8.8", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ]),
    /target_rejected/,
  );
  await assert.rejects(
    () => pinPublicTarget("rtsp://camera.example/live", async () => []),
    /target_rejected/,
  );
});
test("VM preparation isolates state, users, networking and resource limits", () => {
  const a = provisioningPlan(id),
    b = provisioningPlan("00000000-0000-4000-8000-000000000002");
  assert.notEqual(a.stateDirectory, b.stateDirectory);
  // Full UUID-derived Linux identity must also differ for similar UUID prefixes.
  assert.notEqual(a.linuxUser, b.linuxUser);
  assert.equal(a.isolation.sharedHostNetwork, false);
  assert.equal(a.isolation.defaultDenyEgress, true);
  assert.throws(() => provisioningPlan("../../escape"));
});

test("HTTP boundary enforces same origin and actual streamed body limit without exposing secrets", async () => {
  const { sameOrigin, readBody } =
    await import("../src/cloud-assisted/http.js");
  const good = new Request(
    "https://monitoria.cam/api/onboarding/cloud-assisted",
    {
      method: "POST",
      headers: { origin: "https://monitoria.cam" },
      body: JSON.stringify({
        siteId: id,
        mode: "vms_assisted",
        protocol: "other",
      }),
    },
  );
  assert.equal(sameOrigin(good), true);
  assert.equal((await readBody(good, requestSchema)).mode, "vms_assisted");
  const invalidOrigins: Record<string, string>[] = [
    {},
    { origin: "https://evil.example" },
    { origin: "https://monitoria.cam", "sec-fetch-site": "cross-site" },
  ];
  for (const headers of invalidOrigins)
    assert.equal(
      sameOrigin(new Request("https://monitoria.cam/api", { headers })),
      false,
    );
  const oversized = new Request("https://monitoria.cam/api", {
    method: "POST",
    body: JSON.stringify({ password: "x".repeat(5000) }),
  });
  await assert.rejects(
    () => readBody(oversized, requestSchema),
    /invalid_request/,
  );
});
