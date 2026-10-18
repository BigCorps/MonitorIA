import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { validateLocalInstallationKey } from "../agent/src/v104/identity-verify";

test("sealed Ed25519 private key must match the installed public key and key ID", () => {
  const original = generateInstallationIdentity();
  const unrelated = generateInstallationIdentity();
  assert.doesNotThrow(() => validateLocalInstallationKey(
    original.privateKeyPem, original.publicKeyPem, original.keyId,
  ));
  assert.throws(() => validateLocalInstallationKey(
    unrelated.privateKeyPem, original.publicKeyPem, original.keyId,
  ), /installation_private_key_binding_invalid/);
  assert.throws(() => validateLocalInstallationKey(
    original.privateKeyPem, unrelated.publicKeyPem, original.keyId,
  ), /installation_private_key_binding_invalid/);
  assert.throws(() => validateLocalInstallationKey(
    original.privateKeyPem, original.publicKeyPem, unrelated.keyId,
  ), /installation_private_key_binding_invalid/);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  assert.throws(() => validateLocalInstallationKey(
    rsa.privateKey, rsa.publicKey, original.keyId,
  ), /installation_private_key_binding_invalid/);
});

test("missing and damaged local private key never silently re-enable PoP", () => {
  const original = generateInstallationIdentity();
  assert.throws(() => validateLocalInstallationKey(
    "garbled-key", original.publicKeyPem, original.keyId,
  ), /installation_private_key_binding_invalid/);
  assert.throws(() => validateLocalInstallationKey(
    "", original.publicKeyPem, original.keyId,
  ), /installation_private_key_binding_invalid/);
});
