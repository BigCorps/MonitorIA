import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, saveConfig } from "../agent/src/config";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { sealLinuxInstallationIdentity } from "../agent/src/v104/identity-protection";

/**
 * Isolated filesystem upgrade fixture, no Supabase/RTSP/network.
 * Confirms the 1.0.4 optional identity survives serialization without
 * modifying the 1.0.3 pairing, local RTSP or durable evidence files.
 */
test("1.0.3 -> 1.0.4 preserves Agent ID, sealed token, cameras, queue and evidence on disk", async () => {
  const previousDirectory = process.env.MONITORIA_CONFIG_DIR;
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-v104-upgrade-"));
  process.env.MONITORIA_CONFIG_DIR = root;
  try {
    const oldState = {
      schemaVersion: 2,
      secretScope: "local-machine",
      apiBaseUrl: "https://monitoria.cam",
      agentId: "6a933147-77ba-4b44-8b90-a52dd119bad3",
      agentName: "Loja",
      protectedAgentToken: "v2p:unchanged-secret-token",
      pairedAt: "2026-10-13T12:00:00.000Z",
      cameras: {
        "bd743db9-5448-4f52-a2b4-e2cf64d38ff6": {
          protectedRtsp: "v2p:unchanged-rtsp-camera",
          configuredAt: "2026-10-13T12:00:00.000Z",
          channel: 2,
        },
      },
    } as const;
    await writeFile(path.join(root, "agent.json"), JSON.stringify(oldState), { mode: 0o600 });
    await mkdir(path.join(root, "queue"));
    await mkdir(path.join(root, "frames"));
    const evidence = Buffer.from("local-video-not-to-be-deleted");
    await writeFile(path.join(root, "queue", "pending-event.json"), "pending-event");
    await writeFile(path.join(root, "frames", "segment-001.mp4"), evidence);

    const before = await loadConfig();
    assert.ok(before);
    assert.equal(before.installationIdentity, undefined);
    assert.deepEqual(before.cameras, oldState.cameras);
    assert.equal(before.protectedAgentToken, oldState.protectedAgentToken);

    const identity = generateInstallationIdentity();
    before.installationIdentity = {
      keyId: identity.keyId,
      publicKeyPem: identity.publicKeyPem,
      protectedPrivateKey: "v2p:" + sealLinuxInstallationIdentity(
        identity.privateKeyPem, "8c8d0a9d67e44b93a77d8c4d7be31e52",
      ),
    };
    await saveConfig(before);
    const after = await loadConfig();
    assert.ok(after);
    assert.equal(after.agentId, oldState.agentId);
    assert.equal(after.protectedAgentToken, oldState.protectedAgentToken);
    assert.deepEqual(after.cameras, oldState.cameras);
    assert.deepEqual(after.installationIdentity, before.installationIdentity);
    // Chave original ilegível no momento da recuperação: nunca apagá-la
    // antes de o servidor aceitar uma nova chave autorizada pelo owner.
    const replacement = generateInstallationIdentity();
    after.pendingInstallationRecovery = {
      priorKeyId: identity.keyId,
      keyId: replacement.keyId,
      publicKeyPem: replacement.publicKeyPem,
      protectedPrivateKey: "v2p:" + sealLinuxInstallationIdentity(
        replacement.privateKeyPem, "8c8d0a9d67e44b93a77d8c4d7be31e52",
      ),
    };
    await saveConfig(after);
    const pending = await loadConfig();
    assert.ok(pending);
    assert.equal(pending.installationIdentity?.keyId, identity.keyId,
      "cannot overwrite registered key before server CAS approval");
    assert.equal(pending.pendingInstallationRecovery?.priorKeyId, identity.keyId);
    assert.deepEqual(pending.cameras, oldState.cameras);
    assert.equal(pending.protectedAgentToken, oldState.protectedAgentToken);

    // Reboot and successful server acknowledgment: promote the staged key,
    // preserving every camera/RTSP, evidence file and original pairing ID.
    pending.installationIdentity = {
      keyId: replacement.keyId,
      publicKeyPem: replacement.publicKeyPem,
      protectedPrivateKey: pending.pendingInstallationRecovery!.protectedPrivateKey,
    };
    delete pending.pendingInstallationRecovery;
    await saveConfig(pending);
    const recovered = await loadConfig();
    assert.ok(recovered);
    assert.equal(recovered.installationIdentity?.keyId, replacement.keyId);
    assert.equal(recovered.pendingInstallationRecovery, undefined);
    assert.equal(recovered.agentId, oldState.agentId);
    assert.deepEqual(recovered.cameras, oldState.cameras);
    assert.equal(recovered.protectedAgentToken, oldState.protectedAgentToken);
    assert.equal(await readFile(path.join(root, "queue", "pending-event.json"), "utf8"), "pending-event");
    assert.deepEqual(await readFile(path.join(root, "frames", "segment-001.mp4")), evidence);
  } finally {
    if (previousDirectory === undefined) delete process.env.MONITORIA_CONFIG_DIR;
    else process.env.MONITORIA_CONFIG_DIR = previousDirectory;
    await rm(root, { recursive: true, force: true });
  }
});
