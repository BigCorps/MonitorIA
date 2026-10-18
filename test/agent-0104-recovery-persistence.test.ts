import assert from "node:assert/strict";
import test from "node:test";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import {
  persistRecoveredInstallationIdentity,
  persistNewInstallationIdentity,
  persistPendingInstallationRecovery,
} from "../agent/src/v104/recovery-state";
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

test("disk-full before initial enrollment never mutates live identity or allows registration", async () => {
  const identity = generateInstallationIdentity();
  const original = {
    schemaVersion: 2,
    agentId: "6a933147-77ba-4b44-8b90-a52dd119bad3",
    cameras: { sentinel: "unaltered-rtsp" },
    protectedAgentToken: "existing-pairing",
  } as unknown as StoredAgentConfigV2;
  const proposed = {
    keyId: identity.keyId,
    publicKeyPem: identity.publicKeyPem,
    protectedPrivateKey: "v2p:only-a-test-placeholder",
  };
  const persistedCopies: StoredAgentConfigV2[] = [];
  await assert.rejects(
    persistNewInstallationIdentity(original, proposed, async (_next) => {
      throw new Error("ENOSPC: disk full");
    }),
    /ENOSPC/,
  );
  assert.equal(original.installationIdentity, undefined, "failed write must leave in-memory state untouched");
  const durable = await persistNewInstallationIdentity(original, proposed, async (next) => {
    persistedCopies.push(structuredClone(next));
  });
  assert.equal(persistedCopies.length, 1);
  assert.deepEqual(persistedCopies[0], durable);
  assert.equal(durable.installationIdentity?.keyId, identity.keyId);
  assert.equal(original.installationIdentity, undefined);
  assert.deepEqual(durable.cameras, original.cameras);
  await assert.rejects(
    persistNewInstallationIdentity(durable, proposed, async () => undefined),
    /installation_identity_already_exists/,
  );
});

test("failed pending-key persistence never changes the original PoP identity", async () => {
  const old = generateInstallationIdentity();
  const nextKey = generateInstallationIdentity();
  const original = {
    agentId: "6a933147-77ba-4b44-8b90-a52dd119bad3",
    installationIdentity: {
      keyId: old.keyId, publicKeyPem: old.publicKeyPem, protectedPrivateKey: "v2p:old",
    },
    protectedAgentToken: "unmodified",
    cameras: { sentinel: "rtsp-unchanged" },
  } as unknown as StoredAgentConfigV2;
  const pending = {
    priorKeyId: old.keyId,
    keyId: nextKey.keyId,
    publicKeyPem: nextKey.publicKeyPem,
    protectedPrivateKey: "v2p:pending",
  };
  await assert.rejects(
    persistPendingInstallationRecovery(original, pending, async () => {
      throw new Error("EIO: simulated storage failure");
    }),
    /EIO/,
  );
  assert.equal(original.pendingInstallationRecovery, undefined);
  assert.equal(original.installationIdentity?.keyId, old.keyId);
  const saved = await persistPendingInstallationRecovery(original, pending, async () => undefined);
  assert.equal(saved.pendingInstallationRecovery?.priorKeyId, old.keyId);
  assert.equal(original.pendingInstallationRecovery, undefined);
  assert.deepEqual(saved.cameras, original.cameras);
  await assert.rejects(
    persistPendingInstallationRecovery(saved, pending, async () => undefined),
    /recovery_pending_identity_mismatch/,
  );
});
