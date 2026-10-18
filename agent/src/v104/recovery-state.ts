import type { StoredAgentConfigV2 } from "../config.js";

/**
 * Atomic-in-memory promotion after the server has accepted the new key.
 * The original config object is not touched until the new durable file is
 * committed. Disk-full/power-failure retries preserve the SAME pending key,
 * allowing idempotent signed recovery without ever generating a fresh key.
 */
export async function persistRecoveredInstallationIdentity(
  current: StoredAgentConfigV2,
  persist: (updated: StoredAgentConfigV2) => Promise<unknown>,
): Promise<StoredAgentConfigV2> {
  const pending = current.pendingInstallationRecovery;
  if (!pending || !current.installationIdentity ||
      pending.priorKeyId !== current.installationIdentity.keyId) {
    throw new Error("recovery_pending_identity_mismatch");
  }
  const updated: StoredAgentConfigV2 = {
    ...current,
    installationIdentity: {
      keyId: pending.keyId,
      publicKeyPem: pending.publicKeyPem,
      protectedPrivateKey: pending.protectedPrivateKey,
    },
  };
  delete updated.pendingInstallationRecovery;
  await persist(updated);
  return updated;
}
