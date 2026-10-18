import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import {
  canonicalInstallationMessage,
  generateInstallationIdentity,
  installationKeyId,
  sha256Hex,
  signInstallationRequest,
  verifyInstallationSignature,
} from "../src/lib/agent-installation-proof";

const agentId = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const body = Buffer.from('{"event":"created"}', "utf8");
const base = {
  agentId,
  method: "POST",
  pathAndQuery: "/api/agent/v2/cameras/cam-1/events?upload=true",
  body,
  timestampMs: 1_800_000_000_000,
  nonce: "0123456789abcdefghijklmn",
} as const;

test("Ed25519 installation signing verifies with the registered key", () => {
  const keys = generateInstallationIdentity();
  assert.match(keys.keyId, /^[a-f0-9]{64}$/);
  assert.equal(installationKeyId(keys.publicKeyPem), keys.keyId);
  const proof = signInstallationRequest({ ...keys, ...base });
  assert.equal(proof.bodySha256, sha256Hex(body));
  assert.equal(proof.version, "pop-v1");
  assert.equal(verifyInstallationSignature({
    ...base, publicKeyPem: keys.publicKeyPem, expectedAgentId: agentId,
    expectedKeyId: keys.keyId, proof, nowMs: base.timestampMs,
  }), true);
});

test("copying bearer metadata without the private key cannot sign as another installation", () => {
  const authorized = generateInstallationIdentity();
  const other = generateInstallationIdentity();
  const forged = signInstallationRequest({ ...base, privateKeyPem: other.privateKeyPem, keyId: authorized.keyId });
  assert.equal(verifyInstallationSignature({
    ...base, publicKeyPem: authorized.publicKeyPem, expectedAgentId: agentId,
    expectedKeyId: authorized.keyId, proof: forged, nowMs: base.timestampMs,
  }), false);
});

test("body, target, method, agent and key substitution are rejected", () => {
  const keys = generateInstallationIdentity();
  const proof = signInstallationRequest({ ...base, ...keys });
  const standard = {
    ...base, publicKeyPem: keys.publicKeyPem, expectedAgentId: agentId,
    expectedKeyId: keys.keyId, proof, nowMs: base.timestampMs,
  };
  assert.equal(verifyInstallationSignature({ ...standard, body: Buffer.from("changed") }), false);
  assert.equal(verifyInstallationSignature({ ...standard, method: "GET" }), false);
  assert.equal(verifyInstallationSignature({ ...standard, pathAndQuery: "/api/agent/config" }), false);
  assert.equal(verifyInstallationSignature({ ...standard, expectedAgentId: "50a24312-3326-4a9d-b4cc-33df232b5500" }), false);
  assert.equal(verifyInstallationSignature({ ...standard, expectedKeyId: "a".repeat(64) }), false);
  assert.equal(verifyInstallationSignature({ ...standard, proof: { ...proof, signature: "A".repeat(86) } }), false);
});

test("signature expires and rejects future timestamp outside skew", () => {
  const keys = generateInstallationIdentity();
  const proof = signInstallationRequest({ ...base, ...keys });
  const standard = {
    ...base, publicKeyPem: keys.publicKeyPem, expectedAgentId: agentId,
    expectedKeyId: keys.keyId, proof,
  };
  assert.equal(verifyInstallationSignature({ ...standard, nowMs: base.timestampMs + 89_999 }), true);
  assert.equal(verifyInstallationSignature({ ...standard, nowMs: base.timestampMs + 90_001 }), false);
  assert.equal(verifyInstallationSignature({ ...standard, nowMs: base.timestampMs - 90_001 }), false);
});

test("canonicalizer refuses malformed inputs and delimiter injection", () => {
  const keys = generateInstallationIdentity();
  const values = {
    agentId, keyId: keys.keyId, method: "POST", pathAndQuery: "/api/agent/heartbeat",
    timestampMs: base.timestampMs, nonce: base.nonce, bodySha256: sha256Hex(body),
  };
  assert.doesNotThrow(() => canonicalInstallationMessage(values));
  assert.throws(() => canonicalInstallationMessage({ ...values, pathAndQuery: "/api/agent/heartbeat\nPOST" }));
  assert.throws(() => canonicalInstallationMessage({ ...values, nonce: "bad nonce" }));
  assert.throws(() => canonicalInstallationMessage({ ...values, method: "POST\nGET" }));
  assert.throws(() => canonicalInstallationMessage({ ...values, timestampMs: NaN }));
});

test("first enrollment rejects RSA and other non-Ed25519 SPKI keys", () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  assert.throws(() => installationKeyId(pem), /installation_key_must_be_ed25519/);
});
