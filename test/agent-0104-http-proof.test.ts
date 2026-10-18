import assert from "node:assert/strict";
import test from "node:test";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import {
  decodeInstallationProofHeader,
  INSTALLATION_PROOF_HEADER,
  verifyInstallationHttpRequest,
} from "../src/lib/agent-proof-request";
import {
  encodeInstallationProofHeader,
  signInstallationHttpRequest,
} from "../agent/src/v104/request-proof";

const agentId = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const target = "https://monitoria.cam/api/agent/heartbeat?retry=0";
const identity = generateInstallationIdentity();
const signer = { ...identity, agentId };
const registered = { agentId, keyId: identity.keyId, publicKeyPem: identity.publicKeyPem };
const nowMs = 1_800_000_000_000;

function request(body: string, url = target, timestampMs = nowMs) {
  const proof = signInstallationHttpRequest(signer, "POST", target, body, timestampMs);
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [INSTALLATION_PROOF_HEADER]: encodeInstallationProofHeader(proof),
    },
    body,
  });
}

test("Agent v1.0.4 signs precisely what backend verifies, including query", async () => {
  const req = request('{"a":1}');
  const seen = new Set<string>();
  const claim = async (_agent: string, nonce: string) => !seen.has(nonce) && !!seen.add(nonce);
  assert.equal(await verifyInstallationHttpRequest(req, registered, claim, { nowMs }), true);
  assert.equal(await verifyInstallationHttpRequest(req, registered, claim, { nowMs }), false, "replay must be rejected");
});

test("proof rejects altered body, query or registered key", async () => {
  const claim = async () => true;
  const original = request('{"a":1}');
  const headers = Object.fromEntries(original.headers);
  const altered = new Request(target, { method: "POST", headers, body: '{"a":2}' });
  assert.equal(await verifyInstallationHttpRequest(altered, registered, claim, { nowMs }), false);
  assert.equal(await verifyInstallationHttpRequest(request('{"a":1}', target + "&evil=1"), registered, claim, { nowMs }), false);
  const other = generateInstallationIdentity();
  assert.equal(await verifyInstallationHttpRequest(request('{"a":1}'), { ...registered, publicKeyPem: other.publicKeyPem }, claim, { nowMs }), false);
});

test("proof rejects missing, invalid and expired values", async () => {
  const claim = async () => true;
  const empty = new Request(target, { method: "POST", body: "{}" });
  assert.equal(await verifyInstallationHttpRequest(empty, registered, claim, { nowMs }), false);
  assert.equal(decodeInstallationProofHeader("garbage"), null);
  assert.equal(decodeInstallationProofHeader("X".repeat(5000)), null);
  assert.equal(await verifyInstallationHttpRequest(request("{}", target, nowMs - 90_001), registered, claim, { nowMs }), false);
  assert.equal(await verifyInstallationHttpRequest(request("{}", target, nowMs + 90_001), registered, claim, { nowMs }), false);
});

test("proof checks body size without trusting declared Content-Length", async () => {
  let claimed = 0;
  const req = request('{"a":1}');
  const allowed = await verifyInstallationHttpRequest(req, registered, async () => { claimed++; return true; }, { nowMs, maxBodyBytes: 3 });
  assert.equal(allowed, false);
  assert.equal(claimed, 0);
});

test("initial enrollment preserves the signed body before request.json() consumes it", async () => {
  const requestToEnroll = request(JSON.stringify({
    keyId: registered.keyId,
    publicKeyPem: identity.publicKeyPem,
  }));
  const proofCopy = requestToEnroll.clone();
  const parsed = await requestToEnroll.json() as { keyId: string; publicKeyPem: string };
  assert.equal(parsed.keyId, registered.keyId);
  assert.equal(parsed.publicKeyPem, registered.publicKeyPem);
  let inserted = 0;
  const valid = await verifyInstallationHttpRequest(
    proofCopy, registered,
    async () => { inserted++; return true; },
    { nowMs, maxBodyBytes: 4 * 1024 },
  );
  assert.equal(valid, true, "enrollment must verify original bytes after JSON parsing");
  assert.equal(inserted, 1);
});


test("invalid signer is rejected before cloning HTTP request body", async () => {
  const attacker = generateInstallationIdentity();
  const forged = signInstallationHttpRequest(
    { agentId, keyId: registered.keyId, privateKeyPem: attacker.privateKeyPem },
    "POST", target, "{}", nowMs,
  );
  let cloneCalls = 0;
  let nonceClaims = 0;
  const requestWithUnreadBody = {
    url: target,
    method: "POST",
    headers: new Headers({ [INSTALLATION_PROOF_HEADER]: encodeInstallationProofHeader(forged) }),
    clone() {
      cloneCalls += 1;
      throw new Error("untrusted request body should not be consumed");
    },
  } as unknown as Request;
  assert.equal(await verifyInstallationHttpRequest(
    requestWithUnreadBody, registered,
    async () => { nonceClaims += 1; return true; },
    { nowMs },
  ), false);
  assert.equal(cloneCalls, 0);
  assert.equal(nonceClaims, 0);
});
