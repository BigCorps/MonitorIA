import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync } from "node:crypto";
// @ts-expect-error Standalone Node release script has no declaration file.
import { inspectV104Signing } from "../scripts/preflight-agent-v104-signing.mjs";

function configuration() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    ESIGNER_USERNAME: "test-only", ESIGNER_PASSWORD: "test-only",
    ESIGNER_CREDENTIAL_ID: "test-only", ESIGNER_TOTP_SECRET: "test-only",
    MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"),
    MONITORIA_AGENT_RELEASE_KEY_SHA256: createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex"),
  };
}

test("signing preflight checks real Ed25519 private key and independently pinned fingerprint", () => {
  const env = configuration();
  assert.deepEqual(inspectV104Signing(env), []);
  assert.deepEqual(inspectV104Signing({ ...env, MONITORIA_AGENT_RELEASE_KEY_SHA256: "0".repeat(64) }), ["invalid:release_key_fingerprint_mismatch"]);
  assert.deepEqual(inspectV104Signing({ ...env, MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64: "redacted-invalid-secret" }), ["invalid:release_key_encoding"]);
  assert.deepEqual(inspectV104Signing({ ...env, MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64: Buffer.from("redacted-invalid-secret").toString("base64") }), ["invalid:release_private_key"]);
  const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  assert.deepEqual(inspectV104Signing({ ...env, MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64: Buffer.from(ec.privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64") }), ["invalid:release_key_algorithm"]);
});

test("missing credential diagnostics expose only expected names", () => {
  const env = configuration();
  assert.deepEqual(inspectV104Signing({ ...env, ESIGNER_PASSWORD: "" }), ["missing:ESIGNER_PASSWORD"]);
  assert.equal(JSON.stringify(inspectV104Signing({ ...env, MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64: "PRIVATE_DATA" })).includes("PRIVATE_DATA"), false);
});
