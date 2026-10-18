import assert from "node:assert/strict";
import test from "node:test";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { persistRecoveredInstallationIdentity } from "../agent/src/v104/recovery-state";
import type { StoredAgentConfigV2 } from "../agent/src/config";

test("disk write failure after server ACK retains the exact same pending key for retry", async () => {
  const old = generateInstallationIdentity();
  const newer = generateInstallationIdentity();
  const original = {
    schemaVersion: 2,
    secretScope: "local-machine",
    agentId: "6a933147-77ba-4b44-8b90-a52dd119bad3",
    installationIdentity: {
      keyId: old.keyId, publicKeyPem: old.publicKeyPem,
      protectedPrivateKey: "v2p:old-identity",
    },
    pendingInstallationRecovery: {
      priorKeyId: old.keyId,
      keyId: newer.keyId,
      publicKeyPem: newer.publicKeyPem,
      protectedPrivateKey: "v2p:staged-replacement",
    },
    cameras: { "camera-1": { protectedRtsp: "untouched-rtsp" } },
    protectedAgentToken: "untouched-bearer",
  } as unknown as StoredAgentConfigV2;
  const pendingBefore = structuredClone(original.pendingInstallationRecovery);
  const keyBefore = structuredClone(original.installationIdentity);
  await assert.rejects(
    persistRecoveredInstallationIdentity(original, async () => {
      throw new Error("ENOSPC");
    }),
    /ENOSPC/,
  );
  assert.deepEqual(original.installationIdentity, keyBefore);
  assert.deepEqual(original.pendingInstallationRecovery, pendingBefore);
  let written: StoredAgentConfigV2 | undefined;
  const next = await persistRecoveredInstallationIdentity(original, async (value) => {
    written = value;
  });
  assert.deepEqual(next, written);
  assert.equal(next.installationIdentity?.keyId, newer.keyId);
  assert.equal(next.pendingInstallationRecovery, undefined);
  assert.deepEqual(original.pendingInstallationRecovery, pendingBefore);
  assert.equal(next.protectedAgentToken, original.protectedAgentToken);
  assert.deepEqual(next.cameras, original.cameras);
});

test("wrong prior-key cannot overwrite the current local identity", async () => {
  const old = generateInstallationIdentity();
  const newer = generateInstallationIdentity();
  const value = {
    installationIdentity: { keyId: old.keyId, publicKeyPem: old.publicKeyPem, protectedPrivateKey: "old" },
    pendingInstallationRecovery: {
      priorKeyId: newer.keyId,
      keyId: newer.keyId,
      publicKeyPem: newer.publicKeyPem,
      protectedPrivateKey: "new",
    },
  } as StoredAgentConfigV2;
  let called = false;
  await assert.rejects(persistRecoveredInstallationIdentity(value, async () => { called = true; }));
  assert.equal(called, false);
});
