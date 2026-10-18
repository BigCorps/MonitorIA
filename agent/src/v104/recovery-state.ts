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

/**
 * First enrollment: do not mutate in-memory identity before the encrypted
 * local configuration is durably saved. Failed writes never let an Agent
 * register an ephemeral key with the server.
 */
export async function persistNewInstallationIdentity(
  current: StoredAgentConfigV2,
  identity: NonNullable<StoredAgentConfigV2["installationIdentity"]>,
  persist: (updated: StoredAgentConfigV2) => Promise<unknown>,
): Promise<StoredAgentConfigV2> {
  if (current.installationIdentity || current.pendingInstallationRecovery) {
    throw new Error("installation_identity_already_exists");
  }
  const updated: StoredAgentConfigV2 = {
    ...current,
    installationIdentity: { ...identity },
  };
  await persist(updated);
  return updated;
}

/**
 * Recovery key preparation obeys the same durability guarantee:
 * until written to disk, no replacement can be submitted to the API.
 */
export async function persistPendingInstallationRecovery(
  current: StoredAgentConfigV2,
  pending: NonNullable<StoredAgentConfigV2["pendingInstallationRecovery"]>,
  persist: (updated: StoredAgentConfigV2) => Promise<unknown>,
): Promise<StoredAgentConfigV2> {
  if (!current.installationIdentity ||
      pending.priorKeyId !== current.installationIdentity.keyId ||
      current.pendingInstallationRecovery) {
    throw new Error("recovery_pending_identity_mismatch");
  }
  const updated: StoredAgentConfigV2 = {
    ...current,
    pendingInstallationRecovery: { ...pending },
  };
  await persist(updated);
  return updated;
}
